"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const temporaryDirectory = path.join(os.tmpdir(), `exammate-test-${process.pid}`);
process.env.EXAMMATE_DATA_FILE = path.join(temporaryDirectory, "data.json");
process.env.ADMIN_EMAIL = "teacher@example.test";
process.env.ADMIN_PASSWORD = "teacher-pass-123";

const { createServer } = require("../server");
let server;
let baseUrl;
let adminCookie;
let studentCookie;
let examId;
let objectiveId;
let writtenId;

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

test("ExamMate account, exam, scoring, and access-control flow", async (t) => {
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
  await fs.mkdir(temporaryDirectory, { recursive: true });
  server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  });

  const initial = await request("/api/session");
  assert.equal(initial.status, 200);
  assert.equal(initial.payload.user, null);
  assert.equal((await request("/api/admin/dashboard")).status, 401);
  assert.equal((await request("/server.js")).status, 404);
  assert.equal((await request("/README.md")).status, 404);
  assert.equal((await request("/api/admin/ai-draft", { method: "POST", body: { topic: "Plants" } })).status, 401);

  const teacherLogin = await request("/api/login", { method: "POST", body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD, role: "admin" } });
  assert.equal(teacherLogin.status, 200);
  assert.match(teacherLogin.cookie, /HttpOnly; SameSite=Strict/);
  adminCookie = teacherLogin.cookie.split(";")[0];
  assert.equal(teacherLogin.payload.user.role, "admin");
  assert.equal((await request("/api/admin/ai-draft", { method: "POST", body: { topic: "Plants" }, cookie: adminCookie })).status, 503);

  const registration = await request("/api/register", { method: "POST", body: { name: "Ama Mensah", email: "ama@example.test", password: "student-pass-123" } });
  assert.equal(registration.status, 201);
  assert.equal((await request("/api/login", { method: "POST", body: { email: "ama@example.test", password: "student-pass-123" } })).status, 403);

  const dashboard = await request("/api/admin/dashboard", { cookie: adminCookie });
  const student = dashboard.payload.students.find((item) => item.email === "ama@example.test");
  assert.ok(student);
  assert.equal((await request(`/api/admin/students/${student.id}/approve`, { method: "POST", body: {}, cookie: adminCookie, origin: "https://malicious.example" })).status, 403);
  const approval = await request(`/api/admin/students/${student.id}/approve`, { method: "POST", body: {}, cookie: adminCookie });
  assert.equal(approval.status, 200);
  assert.equal(approval.payload.emailSent, false);
  assert.match(approval.payload.message, /email could not be sent/);

  const created = await request("/api/admin/exams", { method: "POST", body: { title: "Basic 3 Computing", subject: "Computing", topic: "Parts of a computer" }, cookie: adminCookie });
  assert.equal(created.status, 201);
  examId = created.payload.exam.id;
  const objective = await request(`/api/admin/exams/${examId}/questions`, {
    method: "POST",
    cookie: adminCookie,
    body: { prompt: "Which part is the brain of a computer?", kind: "objective", marks: 2, options: { A: "Monitor", B: "CPU", C: "Keyboard", D: "Mouse" }, correct: "B" },
  });
  assert.equal(objective.status, 201);
  objectiveId = objective.payload.question.id;
  const edited = await request(`/api/admin/exams/${examId}/questions/${objectiveId}`, {
    method: "PATCH",
    cookie: adminCookie,
    body: { prompt: "Which part processes computer instructions?", kind: "objective", marks: 3, options: { A: "Monitor", B: "CPU", C: "Keyboard", D: "Mouse" }, correct: "B" },
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.payload.question.marks, 3);
  const written = await request(`/api/admin/exams/${examId}/questions`, { method: "POST", cookie: adminCookie, body: { prompt: "Name one input device.", kind: "written", marks: 2 } });
  assert.equal(written.status, 201);
  writtenId = written.payload.question.id;
  assert.equal((await request(`/api/admin/exams/${examId}/questions/${writtenId}`, { method: "DELETE", cookie: adminCookie })).status, 200);
  const writtenAgain = await request(`/api/admin/exams/${examId}/questions`, { method: "POST", cookie: adminCookie, body: { prompt: "Name one input device.", kind: "written", marks: 2 } });
  writtenId = writtenAgain.payload.question.id;
  assert.equal((await request(`/api/admin/exams/${examId}/publish`, { method: "POST", body: {}, cookie: adminCookie })).status, 200);
  const bank = await request("/api/admin/question-bank", { cookie: adminCookie });
  assert.equal(bank.payload.questions[0].correct, "B");
  assert.equal((await request(`/api/admin/exams/${examId}`, { method: "PATCH", body: { title: "Changed", subject: "Computing" }, cookie: adminCookie })).status, 409);
  const secondExam = await request("/api/admin/exams", { method: "POST", body: { title: "Draft to delete", subject: "Science" }, cookie: adminCookie });
  const copiedQuestion = await request(`/api/admin/exams/${secondExam.payload.exam.id}/questions`, { method: "POST", body: { copyId: objectiveId }, cookie: adminCookie });
  assert.equal(copiedQuestion.status, 201);
  assert.equal(copiedQuestion.payload.question.correct, "B");
  assert.equal((await request(`/api/admin/exams/${secondExam.payload.exam.id}`, { method: "DELETE", cookie: adminCookie })).status, 200);

  const studentLogin = await request("/api/login", { method: "POST", body: { email: "ama@example.test", password: "student-pass-123", role: "student" } });
  assert.equal(studentLogin.status, 200);
  studentCookie = studentLogin.cookie.split(";")[0];
  const studentDashboard = await request("/api/student/dashboard", { cookie: studentCookie });
  assert.equal(studentDashboard.status, 200);
  const publicQuestion = studentDashboard.payload.exams[0].questions.find((item) => item.id === objectiveId);
  assert.ok(publicQuestion);
  assert.equal("correct" in publicQuestion, false);
  assert.equal((await request("/api/admin/dashboard", { cookie: studentCookie })).status, 403);

  const submitted = await request(`/api/student/exams/${examId}/submit`, { method: "POST", cookie: studentCookie, body: { answers: { [objectiveId]: "B", [writtenId]: "Keyboard" } } });
  assert.equal(submitted.status, 201);
  assert.deepEqual({ score: submitted.payload.score, total: submitted.payload.total }, { score: 3, total: 3 });
  assert.equal((await request(`/api/student/exams/${examId}/submit`, { method: "POST", cookie: studentCookie, body: { answers: {} } })).status, 409);
  const scores = await request(`/api/admin/exams/${examId}/scores`, { cookie: adminCookie });
  assert.equal(scores.status, 200);
  assert.equal(scores.payload.submissions[0].answers[writtenId], "Keyboard");
  assert.equal((await request(`/api/admin/students/${student.id}/reset-password`, { method: "POST", body: {}, cookie: adminCookie })).status, 502);
  const stored = JSON.parse(await fs.readFile(process.env.EXAMMATE_DATA_FILE, "utf8"));
  assert.ok(stored.users.every((item) => !("password" in item) && item.passwordHash.includes(":")));
  const removed = await request(`/api/admin/students/${student.id}/remove`, { method: "POST", body: { confirm: true }, cookie: adminCookie });
  assert.equal(removed.status, 200);
  assert.equal((await request("/api/student/dashboard", { cookie: studentCookie })).status, 401);
  assert.equal((await request(`/api/admin/exams/${examId}/scores`, { cookie: adminCookie })).payload.submissions.length, 0);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const invalid = await request("/api/login", { method: "POST", body: { email: process.env.ADMIN_EMAIL, password: "wrong-password", role: "admin" } });
    assert.equal(invalid.status, attempt === 4 ? 429 : 401);
  }
  assert.equal((await request("/api/login", { method: "POST", body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD, role: "admin" } })).status, 429);
});
