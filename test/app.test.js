"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const temporaryDirectory = path.join(os.tmpdir(), `exammate-test-${process.pid}`);
process.env.EXAMMATE_DATA_FILE = path.join(temporaryDirectory, "data.json");
process.env.ADMIN_EMAIL = "admin@example.test";
process.env.ADMIN_PASSWORD = "school-admin-pass";
delete process.env.OPENAI_API_KEY;
delete process.env.GEMINI_API_KEY;

const { createServer } = require("../server");
let server;
let baseUrl;

async function request(route, { method = "GET", body, cookie, origin } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(origin ? { Origin: origin } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json();
  return { status: response.status, payload, cookie: response.headers.get("set-cookie") };
}

async function login(email, password, role) {
  const result = await request("/api/login", { method: "POST", body: { email, password, role } });
  assert.equal(result.status, 200, result.payload.error);
  return result.cookie.split(";")[0];
}

test("administration, teacher assignments, and student exam access are isolated by role", async (t) => {
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
  await fs.mkdir(temporaryDirectory, { recursive: true });
  server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  });

  assert.equal((await request("/api/session")).payload.user, null);
  assert.equal((await request("/api/admin/dashboard")).status, 401);
  assert.equal((await request("/server.js")).status, 404);
  for (const file of ["/sw.js", "/static/app.webmanifest"]) assert.equal((await fetch(`${baseUrl}${file}`)).status, 200);
  assert.equal((await request("/README.md")).status, 404);
  assert.equal((await request("/api/register", { method: "POST", body: { email: "pupil@example.test" } })).status, 404);

  assert.equal((await fetch(`${baseUrl}/`, { method: "HEAD" })).status, 200);
  const adminCookie = await login(process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD, "admin");
  assert.equal((await request("/api/teacher/dashboard", { cookie: adminCookie })).status, 403);
  assert.equal((await request("/api/student/dashboard", { cookie: adminCookie })).status, 403);

  const teacherAResult = await request("/api/admin/teachers", {
    method: "POST", cookie: adminCookie, body: { name: "Teacher A", email: "teacher-a@example.test" },
  });
  const teacherBResult = await request("/api/admin/teachers", {
    method: "POST", cookie: adminCookie, body: { name: "Teacher B", email: "teacher-b@example.test" },
  });
  assert.equal(teacherAResult.status, 201);
  assert.equal(teacherBResult.status, 201);
  assert.ok(teacherAResult.payload.temporaryPassword.length >= 8);
  const teacherA = teacherAResult.payload.user;
  const teacherB = teacherBResult.payload.user;

  const pupilAResult = await request("/api/admin/students", {
    method: "POST", cookie: adminCookie,
    body: { name: "Ama Mensah", email: "ama@example.test", teacherId: teacherA.id },
  });
  const pupilBResult = await request("/api/admin/students", {
    method: "POST", cookie: adminCookie,
    body: { name: "Kojo Boateng", email: "kojo@example.test", teacherId: teacherB.id },
  });
  assert.equal(pupilAResult.status, 201);
  assert.equal(pupilBResult.status, 201);
  const pupilA = pupilAResult.payload.user;
  const pupilB = pupilBResult.payload.user;
  assert.equal(pupilA.teacherName, "Teacher A");

  const dashboard = await request("/api/admin/dashboard", { cookie: adminCookie });
  assert.equal(dashboard.payload.teachers.length, 2);
  assert.equal(dashboard.payload.students.length, 2);
  assert.equal((await request("/api/admin/students", { method: "POST", cookie: adminCookie, body: { name: "Wrong teacher", email: "bad@example.test", teacherId: "not-a-teacher" } })).status, 400);
  assert.equal((await request(`/api/admin/students/${pupilA.id}/assignment`, { method: "PATCH", cookie: adminCookie, body: { teacherId: teacherB.id }, origin: "https://malicious.example" })).status, 403);

  const named = await request("/api/admin/students", { method: "POST", cookie: adminCookie, body: { name: "Ebenezer Bremang", password: "chosen-pass-1" } });
  assert.equal(named.payload.user.email, "ebenezerbremang@excelmontessori.edu");
  await login(named.payload.user.email, "chosen-pass-1", "student");
  const panel = await request("/api/admin/dashboard", { cookie: adminCookie });
  assert.equal(panel.payload.students.find((item) => item.id === named.payload.user.id).password, "chosen-pass-1");
  assert.ok(panel.payload.teachers.every((item) => !("password" in item) && !("visiblePassword" in item)));
  const namesake = await request("/api/admin/students", { method: "POST", cookie: adminCookie, body: { name: "Ebenezer Bremang" } });
  assert.equal(namesake.payload.user.email, "ebenezerbremang2@excelmontessori.edu");
  assert.equal((await request("/api/admin/students", { method: "POST", cookie: adminCookie, body: { name: "Short Pass", password: "abc" } })).status, 400);
  for (const extra of [named, namesake]) await request(`/api/admin/users/${extra.payload.user.id}`, { method: "DELETE", cookie: adminCookie, body: { confirm: true } });

  const wrongPage = await request("/api/login", { method: "POST", body: { email: teacherA.email, password: teacherAResult.payload.temporaryPassword, role: "student" } });
  assert.equal(wrongPage.status, 401);
  assert.match(wrongPage.payload.error, /Teacher sign in/);
  const teacherCookie = await login(teacherA.email, teacherAResult.payload.temporaryPassword, "teacher");
  assert.equal((await request("/api/admin/dashboard", { cookie: teacherCookie })).status, 403);
  assert.equal((await request("/api/student/dashboard", { cookie: teacherCookie })).status, 403);
  assert.equal((await request("/api/admin/teachers", { method: "POST", cookie: teacherCookie, body: {} })).status, 403);
  assert.equal((await request("/api/teacher/ai-draft", { method: "POST", cookie: teacherCookie, body: { topic: "Plants" } })).status, 503);
  const realFetch = global.fetch;
  const sent = [];
  process.env.OPENAI_API_KEY = "test-key";
  global.fetch = async (url, options) => {
    if (!String(url).startsWith("https://api.openai.com/")) return realFetch(url, options);
    sent.push(JSON.parse(options.body).messages[1].content);
    const [system] = JSON.parse(options.body).messages;
    const wanted = system.content.match(/exactly (\d+) (objective|written)/);
    const questions = wanted
      ? Array.from({ length: Number(wanted[1]) }, (_, index) => ({ prompt: `Question ${index}`, kind: wanted[2], marks: 1, options: { A: "a", B: "b", C: "c", D: "d" }, correct: "A" }))
      : [{ prompt: "What is a plant?", kind: "written", marks: 2 }];
    return Response.json({ choices: [{ message: { content: JSON.stringify({ questions }) } }] });
  };
  const draft = (body) => request("/api/teacher/ai-draft", { method: "POST", cookie: teacherCookie, body });
  assert.equal((await draft({ text: "Plants make food." })).status, 200);
  const docx = await fs.readFile(path.join(__dirname, "sample.docx"));
  assert.equal((await draft({ file: { name: "notes.docx", data: docx.toString("base64") } })).status, 200);
  const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(2 * 1024 * 1024, 32)]).toString("base64");
  const full = await draft({ file: { name: "notes.pdf", data: pdf } });
  assert.equal(full.status, 200);
  assert.equal(full.payload.questions.filter((item) => item.kind === "objective").length, 30);
  assert.equal(full.payload.questions.filter((item) => item.kind === "written").length, 20);
  assert.equal((await draft({ file: { name: "notes.exe", data: "aGVsbG8=" } })).status, 400);
  assert.match(sent[0][0].text, /Plants make food/);
  assert.ok(sent.some((content) => /Roots & leaves/.test(content[0].text)));
  assert.ok(sent.some((content) => content[1]?.type === "file"));
  global.fetch = realFetch;
  delete process.env.OPENAI_API_KEY;
  process.env.GEMINI_API_KEY = "test-key";
  global.fetch = async (url, options) => {
    if (!String(url).startsWith("https://generativelanguage.googleapis.com/")) return realFetch(url, options);
    assert.equal(JSON.parse(options.body).contents[0].parts[0].text, "Source material:\nPlants make food.");
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ questions: [{ prompt: "What is a leaf?", kind: "written", marks: 1 }] }) }] } }] });
  };
  assert.equal((await draft({ text: "Plants make food." })).payload.questions[0].prompt, "What is a leaf?");
  global.fetch = realFetch;
  delete process.env.GEMINI_API_KEY;
  const teacherDashboard = await request("/api/teacher/dashboard", { cookie: teacherCookie });
  assert.deepEqual(teacherDashboard.payload.students.map((student) => student.id), [pupilA.id]);
  assert.deepEqual(teacherDashboard.payload.exams, []);

  const createdExam = await request("/api/teacher/exams", {
    method: "POST", cookie: teacherCookie,
    body: { title: "Basic 3 Computing", subject: "Computing", topic: "Parts of a computer" },
  });
  assert.equal(createdExam.status, 201);
  const examId = createdExam.payload.exam.id;
  const objective = await request(`/api/teacher/exams/${examId}/questions`, {
    method: "POST", cookie: teacherCookie,
    body: { prompt: "Which part processes computer instructions?", kind: "objective", marks: 3, options: { A: "Monitor", B: "CPU", C: "Keyboard", D: "Mouse" }, correct: "B" },
  });
  assert.equal(objective.status, 201);
  const objectiveId = objective.payload.question.id;
  const written = await request(`/api/teacher/exams/${examId}/questions`, {
    method: "POST", cookie: teacherCookie,
    body: { prompt: "Name one input device.", kind: "written", marks: 2 },
  });
  assert.equal(written.status, 201);
  const writtenId = written.payload.question.id;
  assert.equal((await request(`/api/teacher/exams/${examId}/publish`, { method: "POST", body: {}, cookie: teacherCookie })).status, 200);
  const bank = await request("/api/teacher/question-bank", { cookie: teacherCookie });
  assert.equal(bank.payload.questions[0].correct, "B");

  // Asking again for the same topic tells the AI what was already asked and drops repeats.
  process.env.OPENAI_API_KEY = "test-key";
  global.fetch = async (url, options) => {
    if (!String(url).startsWith("https://api.openai.com/")) return realFetch(url, options);
    assert.match(JSON.parse(options.body).messages[1].content[1].text, /Name one input device/);
    const questions = ["Name one input device.", "Name one output device."].map((prompt) => ({ prompt, kind: "written", marks: 1 }));
    return Response.json({ choices: [{ message: { content: JSON.stringify({ questions }) } }] });
  };
  const again = await request("/api/teacher/ai-draft", { method: "POST", cookie: teacherCookie, body: { topic: "parts of a computer" } });
  assert.deepEqual(again.payload.questions.map((question) => question.prompt), ["Name one output device."]);
  global.fetch = realFetch;
  delete process.env.OPENAI_API_KEY;

  const teacherBCookie = await login(teacherB.email, teacherBResult.payload.temporaryPassword, "teacher");
  assert.deepEqual((await request("/api/teacher/dashboard", { cookie: teacherBCookie })).payload.students.map((student) => student.id), [pupilB.id]);
  assert.equal((await request(`/api/teacher/exams/${examId}/scores`, { cookie: teacherBCookie })).status, 403);
  const secondDraft = await request("/api/teacher/exams", {
    method: "POST", cookie: teacherCookie,
    body: { title: "Reuse question", subject: "Computing", topic: "Computer parts" },
  });
  const copiedQuestion = await request(`/api/teacher/exams/${secondDraft.payload.exam.id}/questions`, {
    method: "POST", cookie: teacherCookie, body: { copyId: objectiveId },
  });
  assert.equal(copiedQuestion.status, 201);
  assert.equal(copiedQuestion.payload.question.correct, "B");

  const studentCookie = await login(pupilA.email, pupilAResult.payload.temporaryPassword, "student");
  const studentDashboard = await request("/api/student/dashboard", { cookie: studentCookie });
  assert.deepEqual(studentDashboard.payload.exams.map((exam) => exam.id), [examId]);
  assert.equal("correct" in studentDashboard.payload.exams[0].questions[0], false);
  assert.equal((await request("/api/admin/dashboard", { cookie: studentCookie })).status, 403);
  assert.equal((await request("/api/teacher/dashboard", { cookie: studentCookie })).status, 403);
  const otherStudentCookie = await login(pupilB.email, pupilBResult.payload.temporaryPassword, "student");
  assert.equal((await request(`/api/student/exams/${examId}/submit`, {
    method: "POST", cookie: otherStudentCookie, body: { answers: { [objectiveId]: "B" } },
  })).status, 404);

  const submitted = await request(`/api/student/exams/${examId}/submit`, {
    method: "POST", cookie: studentCookie,
    body: { answers: { [objectiveId]: "B", [writtenId]: "keyboard" } },
  });
  assert.equal(submitted.status, 201);
  assert.deepEqual({ score: submitted.payload.score, total: submitted.payload.total }, { score: 3, total: 3 });
  assert.equal((await request(`/api/student/exams/${examId}/submit`, { method: "POST", cookie: studentCookie, body: { answers: {} } })).status, 409);
  // No key here, so AI marking fails; pupils see no answers until the paper is marked.
  const waiting = (await request("/api/student/dashboard", { cookie: studentCookie })).payload.submissions[0];
  assert.equal(waiting.reviewed, false);
  assert.equal(waiting.marked, false);
  assert.equal(waiting.questions, undefined);
  process.env.OPENAI_API_KEY = "test-key";
  global.fetch = async (url, options) => String(url).startsWith("https://api.openai.com/")
    ? Response.json({ choices: [{ message: { content: JSON.stringify({ results: [{ id: writtenId, marks: 9, feedback: "Good." }], advice: "Practise input devices." }) } }] })
    : realFetch(url, options);
  const submissionId = (await request(`/api/teacher/exams/${examId}/scores`, { cookie: teacherCookie })).payload.submissions[0].id;
  assert.equal((await request(`/api/teacher/submissions/${submissionId}/mark`, { method: "POST", body: {}, cookie: teacherCookie })).status, 202);
  let marked;
  for (let attempt = 0; attempt < 50 && marked?.marking !== "ready"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    marked = (await request(`/api/teacher/exams/${examId}/scores`, { cookie: teacherCookie })).payload.submissions[0];
  }
  global.fetch = realFetch;
  delete process.env.OPENAI_API_KEY;
  assert.equal(marked.written[writtenId].marks, 2, "marks are capped at the maximum");
  assert.equal(marked.advice, "Practise input devices.");
  const instant = (await request("/api/student/dashboard", { cookie: studentCookie })).payload.submissions[0];
  assert.deepEqual([instant.score, instant.total, instant.reviewed], [5, 5, false]);
  assert.deepEqual(instant.questions.map((question) => question.correct), ["B. CPU", ""]);
  const review = (marks, cookie) => request(`/api/teacher/submissions/${submissionId}/review`, { method: "POST", cookie, body: { marks: { [writtenId]: marks } } });
  assert.equal((await review(5, teacherCookie)).status, 400);
  assert.equal((await review(1, teacherBCookie)).status, 404);
  assert.equal((await review(1, teacherCookie)).status, 200);
  assert.equal((await request("/api/student/dashboard", { cookie: studentCookie })).payload.submissions[0].score, 4);

  const results = await request(`/api/teacher/exams/${examId}/scores`, { cookie: teacherCookie });
  assert.equal(results.payload.submissions[0].answers[writtenId], "keyboard");
  assert.equal((await request(`/api/teacher/exams/${examId}`, { method: "PATCH", cookie: teacherCookie, body: { title: "Changed", subject: "Computing", topic: "Topic" } })).status, 409);

  // Messages: teacher with own students and the administrator; pupils only with their teacher.
  const adminId = (await request("/api/session", { cookie: adminCookie })).payload.user.id;
  const send = (to, cookie, text = "Hello") => request(`/api/messages/${to}`, { method: "POST", cookie, body: { text } });
  const names = async (cookie) => (await request("/api/messages", { cookie })).payload.contacts.map((contact) => contact.name).sort();
  assert.deepEqual(await names(studentCookie), ["Teacher A"]);
  assert.deepEqual(await names(teacherCookie), ["Ama Mensah", "School Administrator"]);
  assert.deepEqual(await names(adminCookie), ["Teacher A", "Teacher B"]);
  assert.equal((await send(teacherA.id, studentCookie, "I need help")).status, 201);
  assert.equal((await send(pupilA.id, teacherCookie)).status, 201);
  assert.equal((await send(teacherA.id, adminCookie)).status, 201);
  assert.equal((await send(adminId, teacherCookie)).status, 201);
  for (const [to, cookie] of [[adminId, studentCookie], [teacherB.id, studentCookie], [pupilB.id, studentCookie], [pupilA.id, adminCookie], [pupilB.id, teacherCookie], [teacherB.id, teacherCookie]]) {
    assert.equal((await send(to, cookie)).status, 403);
    assert.equal((await request(`/api/messages/${to}`, { cookie })).status, 403);
  }
  assert.equal((await send(teacherA.id, studentCookie, "  ")).status, 400);
  assert.equal((await request("/api/messages")).status, 401);
  const unread = async () => (await request("/api/messages", { cookie: teacherCookie })).payload.contacts.find((contact) => contact.id === pupilA.id).unread;
  assert.equal(await unread(), 1);
  await request(`/api/messages/${pupilA.id}/read`, { method: "POST", cookie: teacherCookie, body: {} });
  assert.equal(await unread(), 0);
  const thread = (await request(`/api/messages/${teacherA.id}`, { cookie: studentCookie })).payload.messages;
  assert.deepEqual(thread.map((message) => [message.text, message.mine, message.read]), [["I need help", true, true], ["Hello", false, false]]);

  const reset = await request(`/api/admin/users/${pupilA.id}/reset-password`, { method: "POST", cookie: adminCookie, body: {} });
  assert.equal(reset.status, 200);
  assert.ok(reset.payload.temporaryPassword);
  const overview = (await request("/api/admin/dashboard", { cookie: adminCookie })).payload;
  assert.ok(overview.exams.some((exam) => exam.id === examId && exam.ownerId === teacherA.id));
  assert.ok(overview.submissions.some((item) => item.userId === pupilA.id && item.student.name));
  assert.equal(JSON.stringify(overview).includes("passwordHash"), false);
  assert.equal((await request("/api/admin/dashboard", { cookie: teacherCookie })).status, 403);
  const afterReset = await request("/api/admin/dashboard", { cookie: adminCookie });
  assert.equal(afterReset.payload.students.find((item) => item.id === pupilA.id).password, reset.payload.temporaryPassword);
  const seenByTeacher = await request("/api/teacher/dashboard", { cookie: teacherCookie });
  assert.equal(JSON.stringify(seenByTeacher.payload).includes(reset.payload.temporaryPassword), false);
  assert.equal((await request("/api/login", { method: "POST", body: { email: pupilA.email, password: reset.payload.temporaryPassword, role: "student" } })).status, 200);

  assert.equal((await request(`/api/admin/users/${teacherA.id}`, { method: "DELETE", cookie: adminCookie, body: { confirm: true } })).status, 409);
  assert.equal((await request(`/api/admin/students/${pupilA.id}/assignment`, { method: "PATCH", cookie: adminCookie, body: { teacherId: teacherB.id } })).status, 200);
  assert.deepEqual((await request("/api/teacher/dashboard", { cookie: teacherCookie })).payload.students, []);
  assert.deepEqual((await request("/api/teacher/dashboard", { cookie: teacherBCookie })).payload.students.map((student) => student.id).sort(), [pupilA.id, pupilB.id].sort());
  assert.equal((await request("/api/student/dashboard", { cookie: studentCookie })).payload.exams.length, 0);

  assert.equal((await request(`/api/admin/users/${pupilA.id}`, { method: "DELETE", cookie: adminCookie, body: { confirm: true } })).status, 200);
  assert.equal((await request("/api/student/dashboard", { cookie: studentCookie })).status, 401);
  const afterStudentRemoval = JSON.parse(await fs.readFile(process.env.EXAMMATE_DATA_FILE, "utf8"));
  assert.equal(afterStudentRemoval.submissions.some((submission) => submission.userId === pupilA.id), false);
  assert.equal((await request(`/api/teacher/exams/${examId}/scores`, { cookie: teacherCookie })).payload.submissions.length, 0);
  assert.equal((await request(`/api/admin/users/${pupilB.id}`, { method: "DELETE", cookie: adminCookie, body: { confirm: true } })).status, 200);
  assert.equal((await request(`/api/admin/users/${teacherA.id}`, { method: "DELETE", cookie: adminCookie, body: { confirm: true } })).status, 200);
  assert.equal((await request(`/api/admin/users/${teacherB.id}`, { method: "DELETE", cookie: adminCookie, body: { confirm: true } })).status, 200);

  const stored = JSON.parse(await fs.readFile(process.env.EXAMMATE_DATA_FILE, "utf8"));
  assert.ok(stored.users.every((item) => !("password" in item) && item.passwordHash.includes(":")));
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const invalid = await request("/api/login", { method: "POST", body: { email: process.env.ADMIN_EMAIL, password: "wrong-password", role: "admin" } });
    assert.equal(invalid.status, attempt === 4 ? 429 : 401);
  }
  assert.equal((await request("/api/login", { method: "POST", body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD, role: "admin" } })).status, 429);
});
