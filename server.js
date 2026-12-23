"use strict";

const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const gzip = require("node:util").promisify(require("node:zlib").gzip);
const { docxText } = require("./documents");
const { draftQuestions, markPaper } = require("./ai");

const ROOT = __dirname;
const DATA_FILE = process.env.EXAMMATE_DATA_FILE || path.join(ROOT, "data", "exammate.json");
const SESSION_TTL = 12 * 60 * 60 * 1000;
const LOCK_TIME = 15 * 60 * 1000;
const MAX_BODY = 1024 * 1024;
const MAX_FILE = 8 * 1024 * 1024;
const MAX_UPLOAD_BODY = Math.ceil(MAX_FILE * 4 / 3) + 200 * 1024;
const MAX_SOURCE_TEXT = 60000;
const COOKIE = "exammate_session";
const letters = ["A", "B", "C", "D"];
const EMAIL_DOMAIN = "excelmontessori.edu";
let writeQueue = Promise.resolve();
let mutationQueue = Promise.resolve();

const json = (res, status, value, extraHeaders = {}) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extraHeaders });
  res.end(JSON.stringify(value));
};

function appError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function id() {
  return crypto.randomBytes(16).toString("hex");
}

function temporaryPassword() {
  return crypto.randomBytes(9).toString("base64url");
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  return new Promise((resolve, reject) => crypto.scrypt(password, salt, 64, (error, key) => {
    if (error) reject(error);
    else resolve(`${salt}:${key.toString("hex")}`);
  }));
}

async function verifyPassword(password, stored) {
  const [salt, expected] = String(stored || "").split(":");
  if (!salt || !expected) return false;
  const actual = Buffer.from((await hashPassword(password, salt)).split(":")[1], "hex");
  const target = Buffer.from(expected, "hex");
  return actual.length === target.length && crypto.timingSafeEqual(actual, target);
}

async function readData() {
  try {
    return JSON.parse(await fs.readFile(DATA_FILE, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const adminEmail = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
    const adminPassword = String(process.env.ADMIN_PASSWORD || "");
    if (!adminEmail || adminPassword.length < 8) {
      throw new Error("Set ADMIN_EMAIL and ADMIN_PASSWORD (at least 8 characters) before starting ExamMate.");
    }
    const initial = {
      users: [{
        id: id(),
        name: process.env.ADMIN_NAME || "School Administrator",
        email: adminEmail,
        passwordHash: await hashPassword(adminPassword),
        role: "admin",
        teacherId: null,
        failures: 0,
        lockedUntil: 0,
      }],
      exams: [],
      submissions: [],
      messages: [],
      sessions: {},
    };
    await writeData(initial);
    return initial;
  }
}

function writeData(data) {
  const operation = writeQueue.then(async () => {
    await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
    const temporary = `${DATA_FILE}.${process.pid}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(data), { mode: 0o600 });
    await fs.rename(temporary, DATA_FILE);
  });
  writeQueue = operation.catch(() => {});
  return operation;
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    teacherId: user.teacherId || null,
  };
}

function safeExam(exam, includeAnswers) {
  return { ...exam, questions: exam.questions.map((question) => {
    const copy = { ...question };
    if (!includeAnswers) { delete copy.correct; delete copy.answer; }
    return copy;
  }) };
}

function cookieHeader(token, secure) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(SESSION_TTL / 1000)}${secure ? "; Secure" : ""}`;
}

function cookieToken(req) {
  const pair = (req.headers.cookie || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE}=`));
  return pair ? decodeURIComponent(pair.slice(COOKIE.length + 1)) : "";
}

async function getUser(req, data) {
  const token = cookieToken(req);
  if (!token) return null;
  const key = crypto.createHash("sha256").update(token).digest("hex");
  const session = data.sessions[key];
  if (!session || session.expiresAt < Date.now()) {
    delete data.sessions[key];
    return null;
  }
  return data.users.find((user) => user.id === session.userId) || null;
}

function requireRole(user, role) {
  if (!user) throw appError(401, "Please sign in to continue.");
  if (user.role !== role) throw appError(403, "You do not have permission to view this page.");
}

async function body(req, limit = MAX_BODY) {
  if (req.input) return req.input;
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > limit) throw appError(413, "Request is too large.");
  }
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw appError(400, "Invalid request data."); }
}

function requiredText(value, label, max = 500) {
  const text = String(value || "").trim();
  if (!text || text.length > max) throw appError(400, `${label} is required (maximum ${max} characters).`);
  return text;
}

function validateEmail(value) {
  const email = requiredText(value, "Email", 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw appError(400, "Enter a valid email address.");
  return email;
}

function validateQuestion(input) {
  const kind = input.kind === "written" ? "written" : input.kind === "objective" ? "objective" : "";
  const marks = Number(input.marks);
  if (!kind || !Number.isInteger(marks) || marks < 1 || marks > 1000) throw appError(400, "Choose a question type and marks from 1 to 1000.");
  const question = { id: input.id || id(), prompt: requiredText(input.prompt, "Question", 2000), kind, marks };
  if (kind === "objective") {
    const options = {};
    for (const letter of letters) options[letter] = requiredText(input.options?.[letter], `Option ${letter}`, 500);
    if (!letters.includes(input.correct)) throw appError(400, "Choose the correct answer.");
    question.options = options;
    question.correct = input.correct;
  } else {
    const answer = String(input.answer || "").trim().slice(0, 2000);
    if (answer) question.answer = answer;
  }
  return question;
}

function schoolEmail(data, name) {
  const local = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 60);
  if (!local) throw appError(400, "Enter a name using letters or numbers.");
  let email = `${local}@${EMAIL_DOMAIN}`;
  for (let number = 2; data.users.some((user) => user.email === email); number += 1) email = `${local}${number}@${EMAIL_DOMAIN}`;
  return email;
}

function chosenPassword(value) {
  const password = String(value || "");
  if (!password) return temporaryPassword();
  if (password.length < 8 || password.length > 128) throw appError(400, "Use a password of 8 to 128 characters.");
  return password;
}

function teacherStudents(data, teacherId) {
  return data.users.filter((user) => user.role === "student" && user.teacherId === teacherId);
}

function teacherExam(data, teacher, examId) {
  const exam = data.exams.find((item) => item.id === examId);
  if (!exam) throw appError(404, "Exam not found.");
  if (exam.ownerId !== teacher.id) throw appError(403, "You can only access your own exams.");
  return exam;
}

// Turns what the teacher sent (a topic, typed text, a Word or a PDF file) into message parts for the AI.
function draftSource(input) {
  if (input.file?.data) {
    const name = String(input.file.name || "");
    const buffer = Buffer.from(String(input.file.data), "base64");
    if (!buffer.length || buffer.length > MAX_FILE) throw appError(400, "Choose a file of up to 8 MB.");
    if (/\.pdf$/i.test(name)) {
      if (buffer.toString("latin1", 0, 5) !== "%PDF-") throw appError(400, "That file is not a valid PDF.");
      return [
        { type: "text", text: "Source material is in the attached PDF." },
        { type: "file", file: { filename: "material.pdf", file_data: `data:application/pdf;base64,${buffer.toString("base64")}` } },
      ];
    }
    if (/\.docx$/i.test(name)) {
      let text;
      try { text = docxText(buffer); } catch { throw appError(400, "That Word file could not be read."); }
      if (!text) throw appError(400, "That Word file has no text.");
      return [{ type: "text", text: `Source material:\n${text.slice(0, MAX_SOURCE_TEXT)}` }];
    }
    throw appError(400, "Upload a Word (.docx) or PDF file.");
  }
  const text = String(input.text || "").trim();
  if (text.length > MAX_SOURCE_TEXT) throw appError(400, "The text is too long.");
  if (text) return [{ type: "text", text: `Source material:\n${text}` }];
  return [{ type: "text", text: `Topic: ${requiredText(input.topic, "Topic, text or file", 300)}` }];
}

// Changes to the data file happen one at a time.
function enqueue(task) {
  const operation = mutationQueue.then(task);
  mutationQueue = operation.catch(() => {});
  return operation;
}

// Runs after the pupil has their reply: the AI call is slow and must not hold up anyone else.
async function markSubmission(submissionId) {
  let outcome;
  try {
    const data = await readData();
    const submission = data.submissions.find((item) => item.id === submissionId);
    const exam = data.exams.find((item) => item.id === submission?.examId);
    if (!exam) return;
    outcome = { marking: "ready", ...(await markPaper(exam, submission.answers)) };
  } catch (error) {
    console.error("AI marking failed:", error.message);
    outcome = { marking: "failed" };
  }
  await enqueue(async () => {
    const data = await readData();
    const submission = data.submissions.find((item) => item.id === submissionId);
    if (!submission || submission.reviewedAt) return;
    submission.marking = outcome.marking;
    if (outcome.results) Object.assign(submission, { written: outcome.results, advice: outcome.advice });
    await writeData(data);
  });
}

// What a pupil may see: nothing until both parts are marked, then every answer with what was right.
function studentResult(exam, submission) {
  const { examId, submittedAt, reviewedAt, marking } = submission;
  const hasWritten = Boolean(exam?.questions.some((question) => question.kind === "written"));
  const marked = Boolean(exam) && (!hasWritten || Boolean(reviewedAt) || marking === "ready");
  const result = { examId, submittedAt, hasWritten, marked, marking, reviewed: Boolean(reviewedAt) };
  if (!marked) return result;
  // Numbered as on the paper the pupil sat: tick-box questions first.
  const ordered = [...exam.questions].sort((a, b) => (a.kind === "written") - (b.kind === "written"));
  const questions = ordered.map((question) => {
    const given = submission.answers[question.id] || "";
    const item = { prompt: question.prompt, kind: question.kind, max: question.marks };
    if (question.kind === "objective") {
      const text = (letter) => letter ? `${letter}. ${question.options[letter]}` : "";
      return { ...item, marks: given === question.correct ? question.marks : 0, answer: text(given), correct: text(question.correct) };
    }
    const mark = submission.written?.[question.id];
    return { ...item, marks: mark?.marks || 0, answer: given, correct: question.answer || "", feedback: mark?.feedback || "" };
  });
  const part = (kind) => questions.filter((item) => item.kind === kind)
    .reduce((sum, item) => ({ score: sum.score + item.marks, total: sum.total + item.max }), { score: 0, total: 0 });
  const objective = part("objective");
  const written = part("written");
  return { ...result, score: objective.score + written.score, total: objective.total + written.total, objective, written, comment: submission.comment || "", questions };
}

// Who may write to whom: a teacher with their own students and the administrator, a pupil only with their teacher.
function contactsOf(data, user) {
  if (user.role === "admin") return data.users.filter((other) => other.role === "teacher");
  if (user.role === "teacher") return data.users.filter((other) => other.role === "admin" || (other.role === "student" && other.teacherId === user.id));
  return data.users.filter((other) => other.role === "teacher" && other.id === user.teacherId);
}

function contactFor(data, user, contactId) {
  const contact = contactsOf(data, user).find((other) => other.id === contactId);
  if (!contact) throw appError(403, "You cannot message this person.");
  return contact;
}

const between = (first, second) => (message) => (message.from === first && message.to === second) || (message.from === second && message.to === first);

// Names only: a pupil has no need for anyone's email address here.
const contactCard = (contact) => ({ id: contact.id, name: contact.name, role: contact.role });

function contactList(data, user) {
  return contactsOf(data, user).map((contact) => {
    const thread = (data.messages || []).filter(between(user.id, contact.id));
    const last = thread[thread.length - 1];
    return { ...contactCard(contact), unread: thread.filter((message) => message.to === user.id && !message.readAt).length, last: last ? { text: last.text.slice(0, 80), sentAt: last.sentAt, mine: last.from === user.id } : null };
  }).sort((a, b) => (b.last?.sentAt || "").localeCompare(a.last?.sentAt || "") || a.name.localeCompare(b.name));
}

const messageView = (user) => (message) => ({ id: message.id, text: message.text, sentAt: message.sentAt, mine: message.from === user.id, read: Boolean(message.readAt) });

function secureRequest(req) {
  const origin = req.headers.origin;
  if (!origin) return;
  const host = req.headers.host;
  if (!host || new URL(origin).host !== host) throw appError(403, "Request origin could not be verified.");
}

function studentWithTeacher(data, student) {
  const teacher = data.users.find((user) => user.id === student.teacherId && user.role === "teacher");
  return { ...publicUser(student), teacherName: teacher?.name || "Unassigned" };
}

function adminDashboard(data) {
  return {
    teachers: data.users.filter((user) => user.role === "teacher").map((teacher) => ({
      ...publicUser(teacher),
      studentCount: teacherStudents(data, teacher.id).length,
    })),
    students: data.users.filter((user) => user.role === "student").map((student) => ({ ...studentWithTeacher(data, student), password: student.visiblePassword || "" })),
    exams: data.exams.map((exam) => ({ ...safeExam(exam, true), ownerId: exam.ownerId })),
    submissions: data.submissions.map((submission) => ({ ...submission, student: publicUser(data.users.find((user) => user.id === submission.userId)) })),
  };
}

function teacherDashboard(data, teacher) {
  const assigned = teacherStudents(data, teacher.id);
  const studentIds = new Set(assigned.map((student) => student.id));
  const exams = data.exams.filter((exam) => exam.ownerId === teacher.id);
  const examIds = new Set(exams.map((exam) => exam.id));
  const submissions = data.submissions
    .filter((submission) => examIds.has(submission.examId) && studentIds.has(submission.userId))
    .map((submission) => ({
      ...submission,
      student: publicUser(assigned.find((student) => student.id === submission.userId)),
    }));
  return {
    user: publicUser(teacher),
    students: assigned.map(publicUser),
    exams: exams.map((exam) => safeExam(exam, true)),
    submissions,
  };
}

function createAccount(data, role, input, teacherId = null) {
  const name = requiredText(input.name, "Full name", 100);
  const email = input.email ? validateEmail(input.email) : schoolEmail(data, name);
  if (data.users.some((user) => user.email === email)) throw appError(409, "An account already uses that email.");
  if (role === "student" && teacherId && !data.users.some((user) => user.id === teacherId && user.role === "teacher")) {
    throw appError(400, "Choose an existing teacher or leave the student unassigned.");
  }
  const password = chosenPassword(input.password);
  const user = {
    id: id(),
    name,
    email,
    passwordHash: null,
    role,
    teacherId: role === "student" ? teacherId : null,
    failures: 0,
    lockedUntil: 0,
  };
  return hashPassword(password).then((passwordHash) => {
    user.passwordHash = passwordHash;
    // The school asked for pupil passwords to stay readable by the administrator.
    if (role === "student") user.visiblePassword = password;
    data.users.push(user);
    return { user: role === "student" ? studentWithTeacher(data, user) : publicUser(user), temporaryPassword: password };
  });
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  // Uptime checkers ask with HEAD, which gets the same answer as GET without the body.
  const method = req.method === "HEAD" ? "GET" : req.method;
  const secure = process.env.NODE_ENV === "production";

  if (method === "GET" && url.pathname.startsWith("/api/")) {
    const data = await readData();
    const user = await getUser(req, data);
    if (url.pathname === "/api/session") return json(res, 200, { user: user ? publicUser(user) : null });
    if (url.pathname === "/api/admin/dashboard") {
      requireRole(user, "admin");
      return json(res, 200, adminDashboard(data));
    }
    if (url.pathname === "/api/teacher/dashboard") {
      requireRole(user, "teacher");
      return json(res, 200, teacherDashboard(data, user));
    }
    if (url.pathname === "/api/student/dashboard") {
      requireRole(user, "student");
      const exams = data.exams.filter((exam) => exam.ownerId === user.teacherId && exam.status === "published");
      const submissions = data.submissions.filter((item) => item.userId === user.id).map((item) => studentResult(data.exams.find((exam) => exam.id === item.examId), item));
      return json(res, 200, {
        user: publicUser(user),
        exams: exams.map((exam) => safeExam(exam, false)),
        submissions,
      });
    }
    const threadMatch = url.pathname.match(/^\/api\/messages(?:\/([a-f0-9]+))?$/);
    if (threadMatch) {
      if (!user) throw appError(401, "Please sign in to continue.");
      if (!threadMatch[1]) return json(res, 200, { contacts: contactList(data, user) });
      const contact = contactFor(data, user, threadMatch[1]);
      return json(res, 200, { contact: contactCard(contact), messages: (data.messages || []).filter(between(user.id, contact.id)).map(messageView(user)) });
    }
    if (url.pathname === "/api/teacher/question-bank") {
      requireRole(user, "teacher");
      return json(res, 200, {
        questions: data.exams.filter((exam) => exam.ownerId === user.id && exam.status === "published")
          .flatMap((exam) => exam.questions.map((question) => ({ ...question, sourceTitle: exam.title }))),
      });
    }
    const scoresMatch = url.pathname.match(/^\/api\/teacher\/exams\/([a-f0-9]+)\/scores$/);
    if (scoresMatch) {
      requireRole(user, "teacher");
      const exam = teacherExam(data, user, scoresMatch[1]);
      const assignedIds = new Set(teacherStudents(data, user.id).map((student) => student.id));
      const submissions = data.submissions.filter((item) => item.examId === exam.id && assignedIds.has(item.userId))
        .map((item) => ({ ...item, student: publicUser(data.users.find((student) => student.id === item.userId)) }));
      return json(res, 200, { exam: safeExam(exam, true), submissions });
    }
    throw appError(404, "Page not found.");
  }

  if (method === "GET" && !url.pathname.startsWith("/api/")) {
    const file = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
    if (file !== "index.html" && file !== "sw.js" && !file.startsWith("static/")) throw appError(404, "File not found.");
    const resolved = path.resolve(ROOT, file);
    if (!resolved.startsWith(`${ROOT}${path.sep}`) || file.includes("..")) throw appError(404, "File not found.");
    const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webmanifest": "application/manifest+json; charset=utf-8" };
    try {
      const content = await fs.readFile(resolved);
      // Browsers keep a copy and only download a file again after it changes.
      const etag = `W/"${crypto.createHash("sha1").update(content).digest("base64url")}"`;
      const caching = { "Cache-Control": "no-cache", ETag: etag, Vary: "Accept-Encoding" };
      if (req.headers["if-none-match"] === etag) { res.writeHead(304, caching); return res.end(); }
      const compress = /\.(html|js|css|svg|webmanifest)$/.test(resolved) && /\bgzip\b/.test(req.headers["accept-encoding"] || "");
      const payload = compress ? await gzip(content) : content;
      res.writeHead(200, { ...caching, ...(compress ? { "Content-Encoding": "gzip" } : {}), "Content-Type": types[path.extname(resolved)] || "application/octet-stream", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'", "Referrer-Policy": "same-origin" });
      return res.end(payload);
    } catch (error) {
      if (error.code === "ENOENT") throw appError(404, "File not found.");
      throw error;
    }
  }

  secureRequest(req);

  // Handled before the general body limit so only signed-in teachers can upload large files.
  if (method === "POST" && url.pathname === "/api/teacher/ai-draft") {
    const data = await readData();
    const user = await getUser(req, data);
    requireRole(user, "teacher");
    const upload = await body(req, MAX_UPLOAD_BODY);
    // Questions the teacher typed or pasted are kept as they are; otherwise don't repeat earlier ones.
    const topic = String(upload.topic || "").trim().toLowerCase();
    const used = String(upload.text || "").trim() ? [] : data.exams
      .filter((exam) => exam.ownerId === user.id && (exam.id === upload.examId || exam.topic.toLowerCase() === topic))
      .flatMap((exam) => exam.questions.map((question) => question.prompt)).slice(-200);
    const questions = await draftQuestions(draftSource(upload), Boolean(upload.file?.data), validateQuestion, used);
    return json(res, 200, { questions });
  }

  const input = await body(req);
  const data = await readData();

  if (method === "POST" && url.pathname === "/api/login") {
    const email = String(input.email || "").trim().toLowerCase();
    const password = String(input.password || "");
    const role = ["admin", "teacher", "student"].includes(input.role) ? input.role : "student";
    const user = data.users.find((item) => item.email === email);
    if (user?.lockedUntil > Date.now()) {
      const minutes = Math.ceil((user.lockedUntil - Date.now()) / 60000);
      return json(res, 429, { error: `Sign-in is locked. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` });
    }
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      if (user) {
        user.failures += 1;
        if (user.failures >= 5) { user.failures = 0; user.lockedUntil = Date.now() + LOCK_TIME; }
        await writeData(data);
        if (user.lockedUntil > Date.now()) return json(res, 429, { error: "Too many incorrect attempts. Sign-in is locked for 15 minutes." });
      }
      return json(res, 401, { error: "Email or password is incorrect." });
    }
    // Only someone with the right password learns which sign-in page the account belongs to.
    if (user.role !== role) {
      const page = { admin: "Admin sign in (on the home page)", teacher: "Teacher sign in", student: "Student sign in" }[user.role];
      return json(res, 401, { error: `That is a ${user.role} account. Use ${page}.` });
    }
    user.failures = 0;
    user.lockedUntil = 0;
    for (const [key, session] of Object.entries(data.sessions)) if (session.expiresAt < Date.now()) delete data.sessions[key];
    const token = crypto.randomBytes(32).toString("base64url");
    data.sessions[crypto.createHash("sha256").update(token).digest("hex")] = { userId: user.id, expiresAt: Date.now() + SESSION_TTL };
    await writeData(data);
    return json(res, 200, { user: publicUser(user) }, { "Set-Cookie": cookieHeader(token, secure) });
  }

  if (method === "POST" && url.pathname === "/api/logout") {
    const token = cookieToken(req);
    if (token) delete data.sessions[crypto.createHash("sha256").update(token).digest("hex")];
    await writeData(data);
    return json(res, 200, { message: "Signed out." }, { "Set-Cookie": `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}` });
  }

  if (method === "POST" && url.pathname === "/api/register") throw appError(404, "Accounts are created by the school administrator.");

  const user = await getUser(req, data);
  const messageMatch = url.pathname.match(/^\/api\/messages\/([a-f0-9]+)(\/read)?$/);
  if (method === "POST" && messageMatch) {
    if (!user) throw appError(401, "Please sign in to continue.");
    const contact = contactFor(data, user, messageMatch[1]);
    data.messages ||= [];
    if (messageMatch[2]) {
      const unread = data.messages.filter((message) => message.from === contact.id && message.to === user.id && !message.readAt);
      for (const message of unread) message.readAt = new Date().toISOString();
      if (unread.length) await writeData(data);
      return json(res, 200, { read: unread.length });
    }
    const message = { id: id(), from: user.id, to: contact.id, text: requiredText(input.text, "Message", 1000), sentAt: new Date().toISOString() };
    data.messages.push(message);
    await writeData(data);
    return json(res, 201, { message: messageView(user)(message) });
  }
  if (url.pathname.startsWith("/api/admin/")) requireRole(user, "admin");
  if (url.pathname.startsWith("/api/teacher/")) requireRole(user, "teacher");
  if (method === "POST" && url.pathname.startsWith("/api/student/")) {
    requireRole(user, "student");
    const submitMatch = url.pathname.match(/^\/api\/student\/exams\/([a-f0-9]+)\/submit$/);
    if (submitMatch) {
      const exam = data.exams.find((item) => item.id === submitMatch[1] && item.status === "published" && item.ownerId === user.teacherId);
      if (!exam) throw appError(404, "Published exam not found.");
      if (data.submissions.some((item) => item.examId === exam.id && item.userId === user.id)) throw appError(409, "You have already submitted this exam.");
      const answers = {};
      for (const question of exam.questions) {
        const answer = String(input.answers?.[question.id] || "").trim();
        if (answer.length > 5000) throw appError(400, "An answer is too long.");
        if (question.kind === "objective" && answer && !letters.includes(answer)) throw appError(400, "An objective answer is invalid.");
        answers[question.id] = answer;
      }
      const objective = exam.questions.filter((question) => question.kind === "objective");
      const score = objective.reduce((sum, question) => sum + (answers[question.id] === question.correct ? question.marks : 0), 0);
      const total = objective.reduce((sum, question) => sum + question.marks, 0);
      const hasWritten = exam.questions.some((question) => question.kind === "written");
      const submission = { id: id(), examId: exam.id, userId: user.id, answers, score, total, submittedAt: new Date().toISOString() };
      if (hasWritten) submission.marking = "pending";
      data.submissions.push(submission);
      await writeData(data);
      if (hasWritten) markSubmission(submission.id).catch((error) => console.error(error));
      return json(res, 201, { score, total, message: hasWritten ? "Exam submitted. The AI is marking your paper." : `Exam submitted. You scored ${score} out of ${total}.` });
    }
  }

  if (user?.role === "admin" && url.pathname.startsWith("/api/admin/")) {
  if (method === "POST" && url.pathname === "/api/admin/teachers") {
    const created = await createAccount(data, "teacher", input);
    await writeData(data);
    return json(res, 201, { ...created, message: "Teacher account created. Share the email and password through your school." });
  }
  if (method === "POST" && url.pathname === "/api/admin/students") {
    const created = await createAccount(data, "student", input, input.teacherId || null);
    await writeData(data);
    return json(res, 201, { ...created, message: "Student account created. Share the email and password through your school." });
  }
  const assignmentMatch = url.pathname.match(/^\/api\/admin\/students\/([a-f0-9]+)\/assignment$/);
  if (method === "PATCH" && assignmentMatch) {
    const student = data.users.find((item) => item.id === assignmentMatch[1] && item.role === "student");
    if (!student) throw appError(404, "Student account not found.");
    const teacherId = input.teacherId || null;
    if (teacherId && !data.users.some((item) => item.id === teacherId && item.role === "teacher")) throw appError(400, "Choose an existing teacher or leave the student unassigned.");
    student.teacherId = teacherId;
    await writeData(data);
    return json(res, 200, { student: studentWithTeacher(data, student), message: "Teacher assignment updated." });
  }
  const resetMatch = url.pathname.match(/^\/api\/admin\/users\/([a-f0-9]+)\/reset-password$/);
  if (method === "POST" && resetMatch) {
    const target = data.users.find((item) => item.id === resetMatch[1] && item.role !== "admin");
    if (!target) throw appError(404, "Account not found.");
    const password = chosenPassword(input.password);
    target.passwordHash = await hashPassword(password);
    if (target.role === "student") target.visiblePassword = password;
    target.failures = 0;
    target.lockedUntil = 0;
    await writeData(data);
    return json(res, 200, { temporaryPassword: password, message: `Password changed for ${target.name}. Share it manually.` });
  }
  const removeMatch = url.pathname.match(/^\/api\/admin\/users\/([a-f0-9]+)$/);
  if (method === "DELETE" && removeMatch) {
    const target = data.users.find((item) => item.id === removeMatch[1] && item.role !== "admin");
    if (!target) throw appError(404, "Account not found.");
    if (target.role === "teacher" && teacherStudents(data, target.id).length) throw appError(409, "Reassign this teacher’s students before removing the account.");
    if (input.confirm !== true) throw appError(400, "Confirm account removal first.");
    data.users = data.users.filter((item) => item.id !== target.id);
    data.messages = (data.messages || []).filter((message) => message.from !== target.id && message.to !== target.id);
    if (target.role === "student") data.submissions = data.submissions.filter((item) => item.userId !== target.id);
    if (target.role === "teacher") {
      const examIds = new Set(data.exams.filter((exam) => exam.ownerId === target.id).map((exam) => exam.id));
      data.exams = data.exams.filter((exam) => exam.ownerId !== target.id);
      data.submissions = data.submissions.filter((submission) => !examIds.has(submission.examId));
    }
    for (const [key, session] of Object.entries(data.sessions)) if (session.userId === target.id) delete data.sessions[key];
    await writeData(data);
    return json(res, 200, { message: `${target.name} and related records were removed.` });
  }

  throw appError(404, "Page not found.");
  }

  requireRole(user, "teacher");
  const marking = url.pathname.match(/^\/api\/teacher\/submissions\/([a-f0-9]+)\/(mark|review)$/);
  if (method === "POST" && marking) {
    const submission = data.submissions.find((item) => item.id === marking[1]);
    if (!submission || !teacherStudents(data, user.id).some((student) => student.id === submission.userId)) throw appError(404, "Submission not found.");
    const exam = teacherExam(data, user, submission.examId);
    if (marking[2] === "mark") {
      if (submission.reviewedAt) throw appError(409, "You have already approved these marks.");
      submission.marking = "pending";
      await writeData(data);
      markSubmission(submission.id).catch((error) => console.error(error));
      return json(res, 202, { message: "The AI is marking this paper." });
    }
    const written = {};
    for (const question of exam.questions.filter((item) => item.kind === "written")) {
      const value = input.marks?.[question.id];
      const marks = Number(value);
      if (value === "" || value === undefined || !Number.isInteger(marks) || marks < 0 || marks > question.marks) throw appError(400, `Give every written answer a whole mark. "${question.prompt.slice(0, 60)}" is out of ${question.marks}.`);
      written[question.id] = { marks, feedback: String(input.feedback?.[question.id] || "").trim().slice(0, 1000) };
    }
    Object.assign(submission, { written, comment: String(input.comment || "").trim().slice(0, 1000), marking: "ready", reviewedAt: new Date().toISOString() });
    await writeData(data);
    return json(res, 200, { message: "Saved. The pupil can now see your marks and feedback." });
  }
  if (method === "POST" && url.pathname === "/api/teacher/exams") {
    const exam = {
      id: id(),
      ownerId: user.id,
      title: requiredText(input.title, "Exam title", 160),
      subject: requiredText(input.subject, "Subject", 100),
      topic: requiredText(input.topic, "Topic", 300),
      instructions: String(input.instructions || "").trim().slice(0, 1000),
      status: "draft",
      questions: [],
    };
    data.exams.push(exam);
    await writeData(data);
    return json(res, 201, { exam });
  }

  const questionAction = url.pathname.match(/^\/api\/teacher\/exams\/([a-f0-9]+)\/questions\/([a-f0-9]+)$/);
  if (questionAction && (method === "PATCH" || method === "DELETE")) {
    const exam = teacherExam(data, user, questionAction[1]);
    if (exam.status !== "draft") throw appError(409, "Published exams are read-only.");
    const question = exam.questions.find((item) => item.id === questionAction[2]);
    if (!question) throw appError(404, "Question not found.");
    if (method === "PATCH") {
      const updated = validateQuestion({ ...input, id: question.id });
      exam.questions[exam.questions.indexOf(question)] = updated;
    }
    else exam.questions = exam.questions.filter((item) => item.id !== question.id);
    await writeData(data);
    return json(res, 200, method === "PATCH" ? { question: exam.questions.find((item) => item.id === questionAction[2]) } : { message: "Question deleted." });
  }

  const examAction = url.pathname.match(/^\/api\/teacher\/exams\/([a-f0-9]+)(?:\/(questions|publish))?$/);
  if (examAction) {
    const exam = teacherExam(data, user, examAction[1]);
    if (method === "DELETE" && !examAction[2]) {
      const examId = exam.id;
      data.exams = data.exams.filter((item) => item.id !== examId);
      data.submissions = data.submissions.filter((item) => item.examId !== examId);
      await writeData(data);
      return json(res, 200, { message: "Exam and submissions deleted." });
    }
    if (method === "PATCH" && !examAction[2]) {
      if (exam.status !== "draft") throw appError(409, "Published exams are read-only.");
      exam.title = requiredText(input.title, "Exam title", 160);
      exam.subject = requiredText(input.subject, "Subject", 100);
      exam.topic = requiredText(input.topic, "Topic", 300);
      exam.instructions = String(input.instructions || "").trim().slice(0, 1000);
      await writeData(data);
      return json(res, 200, { exam });
    }
    if (method === "POST" && examAction[2] === "publish") {
      if (!exam.questions.length) throw appError(400, "Add at least one question before publishing.");
      exam.status = "published";
      await writeData(data);
      return json(res, 200, { message: "Exam published." });
    }
    if (exam.status !== "draft") throw appError(409, "Published exams are read-only.");
    if (method === "POST" && examAction[2] === "questions" && input.copyId) {
      const source = data.exams.find((item) => item.ownerId === user.id && item.status === "published" && item.questions.some((question) => question.id === input.copyId));
      const original = source?.questions.find((question) => question.id === input.copyId);
      if (!original) throw appError(404, "Published question not found.");
      const copy = { ...original, id: id(), options: original.options ? { ...original.options } : undefined };
      exam.questions.push(copy);
      await writeData(data);
      return json(res, 201, { question: copy });
    }
    if (method === "POST" && examAction[2] === "questions") {
      const question = validateQuestion(input);
      exam.questions.push(question);
      await writeData(data);
      return json(res, 201, { question });
    }
  }

  throw appError(404, "Page not found.");
}

// A server restart interrupts AI marking, so pick up any paper that was left waiting.
async function resumeMarking() {
  const data = await enqueue(readData);
  for (const submission of data.submissions.filter((item) => item.marking === "pending")) await markSubmission(submission.id);
}

function createServer() {
  return http.createServer((req, res) => {
    const fail = (error) => {
      if (res.headersSent) return res.destroy(error);
      const status = error.status || 500;
      if (status === 500 || !error.status) console.error(error);
      json(res, status, { error: status >= 500 && !error.status ? "Something went wrong. Please try again." : error.message });
    };
    const run = () => handle(req, res).catch(fail);
    // AI drafting saves nothing, so it must not hold up other people's sign-ins and submissions.
    if (req.method === "GET" || req.method === "HEAD" || req.url === "/api/teacher/ai-draft") return run();
    // Receive the whole request first, so one slow phone does not hold up everyone else.
    body(req).then((input) => { req.input = input; enqueue(run); }, fail);
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  createServer().listen(port, () => console.log(`ExamMate is running at http://localhost:${port}`));
  resumeMarking().catch((error) => console.error(error.message));
}

module.exports = { createServer, hashPassword, verifyPassword, validateQuestion };
