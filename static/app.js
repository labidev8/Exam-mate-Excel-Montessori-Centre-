(() => {
  "use strict";

  const DATA_KEY = "exammate-static-demo-v1";
  const SESSION_KEY = "exammate-static-session-v1";
  const letters = ["A", "B", "C", "D"];
  const app = document.getElementById("app");
  let screen = "home";
  let activeExamId = "";
  let message = "";

  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
  const makeId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const getData = () => JSON.parse(localStorage.getItem(DATA_KEY) || "null") || seedData();
  const saveData = (data) => localStorage.setItem(DATA_KEY, JSON.stringify(data));
  const getSession = () => localStorage.getItem(SESSION_KEY) || "";
  const getUser = (data = getData()) => data.users.find((user) => user.id === getSession()) || null;
  const getExam = (id, data = getData()) => data.exams.find((exam) => exam.id === id);
  const getSubmission = (examId, userId, data = getData()) =>
    data.submissions.find((submission) => submission.examId === examId && submission.userId === userId);

  function seedData() {
    const data = {
      users: [
        { id: "demo-teacher", name: "School Teacher", email: "teacher@exam-mate.local", password: "teacher1234", role: "admin", approved: true },
        { id: "demo-student", name: "Ama Mensah", email: "student@exam-mate.local", password: "student1234", role: "student", approved: true },
      ],
      exams: [{
        id: "demo-exam", title: "Our Environment", subject: "Science", topic: "Plants and animals",
        instructions: "Choose the best answer for each question.", status: "published",
        questions: [
          { id: "demo-q1", kind: "objective", prompt: "Which of these is a plant?", marks: 2, options: { A: "Mango", B: "Stone", C: "Chair", D: "River" }, correct: "A" },
          { id: "demo-q2", kind: "objective", prompt: "Which part of a plant takes in water?", marks: 2, options: { A: "Flower", B: "Root", C: "Fruit", D: "Leaf" }, correct: "B" },
          { id: "demo-q3", kind: "written", prompt: "Name one thing plants need to grow.", marks: 2 },
        ],
      }],
      submissions: [],
    };
    saveData(data);
    return data;
  }

  function setMessage(text) {
    message = text;
  }

  function header(user) {
    const theme = user?.role === "admin" ? "admin-theme" : "student-theme";
    const navigation = user
      ? `<a href="#" data-action="dashboard">${user.role === "admin" ? "Teacher dashboard" : "My exams"}</a><button class="nav-button" data-action="logout">Sign out</button>`
      : `<a href="#" data-screen="login">Student sign in</a><a href="#" data-screen="teacher-login">Teacher sign in</a>`;
    return `<header class="topbar ${theme}">
      <a class="brand" href="#" data-screen="home"><span class="brand-mark">E</span> ExamMate</a>
      <nav>${navigation}</nav>
    </header>`;
  }

  function shell(content, user = getUser()) {
    const warning = `<aside class="demo-warning"><strong>Demo only:</strong> data is stored in this browser, not shared or protected. Don’t enter real student information.</aside>`;
    app.innerHTML = `${header(user)}<main class="page">${message ? `<div class="flash success" role="status">${escapeHtml(message)}</div>` : ""}${content}${warning}</main><footer class="footer">ExamMate <span>•</span> Browser-based demo <button class="text-button" data-action="reset">Reset demo data</button></footer>`;
    message = "";
  }

  function renderHome() {
    const user = getUser();
    shell(`<section class="hero">
      <div class="hero-copy"><span class="eyebrow">A brighter way to prepare</span>
        <h1>Ready to show<br>what you know?</h1>
        <p>Practice, learn, and take your exams with confidence. Made for basic schools in Ghana.</p>
        <div class="actions"><a class="button primary" href="#" data-screen="register">Create student account</a><a class="button quiet" href="#" data-screen="login">Student sign in</a></div>
        <a class="teacher-link" href="#" data-screen="teacher-login">Are you a teacher? Sign in here →</a>
      </div>
      <div class="hero-art" aria-hidden="true"><div class="spark">✦</div><div class="paper-card"><div class="paper-heading">TODAY'S GOAL</div><div class="paper-check">✓</div><strong>Do your best!</strong><span>One question at a time</span><div class="paper-lines"></div></div></div>
    </section>
    <section class="feature-row"><div><span class="feature-icon coral">✦</span><strong>Practice at your pace</strong><small>Clear questions, no surprises.</small></div><div><span class="feature-icon yellow">✓</span><strong>See how you did</strong><small>Get your objective score at once.</small></div><div><span class="feature-icon teal">♡</span><strong>Made for learners</strong><small>Simple, friendly, and phone-ready.</small></div></section>
    <section class="demo-credentials"><h2>Try the demo</h2><p>Teacher: <code>teacher@exam-mate.local</code> / <code>teacher1234</code></p><p>Student: <code>student@exam-mate.local</code> / <code>student1234</code></p><p>Demo accounts and exam data are saved only in this browser.</p></section>`, user);
  }

  function renderAuth(mode) {
    const registering = mode === "register";
    const teacher = mode === "teacher-login";
    const title = registering ? "Let’s get started." : teacher ? "Teacher sign in." : "Welcome back!";
    const subtitle = registering ? "Create your account and ask your teacher to approve it." : teacher ? "Your classroom tools, all in one place." : "Sign in to find your published exams.";
    shell(`<section class="auth-wrap"><div class="auth-intro"><span class="eyebrow">${teacher ? "TEACHER SPACE" : "STUDENT SPACE"}</span><h1>${title}</h1><p>${subtitle}</p></div>
      <form class="panel auth-form" data-form="auth" data-mode="${mode}">
        ${registering ? `<label>Your name<input name="name" autocomplete="name" maxlength="100" required></label>` : ""}
        <label>Email address<input name="email" type="email" autocomplete="email" maxlength="254" required></label>
        <label>Password<input name="password" type="password" autocomplete="${registering ? "new-password" : "current-password"}" minlength="${registering ? "8" : "1"}" required></label>
        <button class="button primary full" type="submit">${registering ? "Request an account" : teacher ? "Sign in to admin" : "Student sign in"}</button>
        ${registering ? `<p class="form-note">Your teacher will approve your account before you can sign in.</p>` : ""}
        <p class="auth-switch">${registering ? `Already have an account? <a href="#" data-screen="login">Sign in</a>` : teacher ? `Looking for the student page? <a href="#" data-screen="login">Student sign in</a>` : `New to ExamMate? <a href="#" data-screen="register">Request an account</a>`}</p>
      </form></section>`);
  }

  function renderAdmin() {
    const data = getData();
    const pending = data.users.filter((user) => user.role === "student" && !user.approved);
    const students = data.users.filter((user) => user.role === "student" && user.approved);
    const exams = data.exams;
    const submissions = data.submissions;
    const studentRows = students.length ? students.map((student) => `<div class="student-row"><div><strong>${escapeHtml(student.name)}</strong><span>${escapeHtml(student.email)}</span></div><div class="row-actions"><button class="text-button" data-action="reset-password" data-id="${student.id}">Reset password</button>${student.id !== "demo-student" ? `<button class="text-button danger-text" data-action="remove-student" data-id="${student.id}">Remove</button>` : ""}</div></div>`).join("") : `<p class="muted">Approved student accounts will appear here.</p>`;
    const requestRows = pending.map((student) => `<div class="student-row"><div><strong>${escapeHtml(student.name)}</strong><span>${escapeHtml(student.email)}</span></div><button class="button small teal-button" data-action="approve" data-id="${student.id}">Approve</button></div>`).join("");
    const examCards = exams.length ? `<div class="exam-grid admin-exam-grid">${exams.map((exam) => `<article class="exam-card demo-panel"><div class="exam-card-top"><span class="subject-chip">${escapeHtml(exam.subject)}</span><span class="status ${exam.status}">${exam.status}</span></div><h3>${escapeHtml(exam.title)}</h3><p>${exam.questions.length} questions${exam.topic ? ` · ${escapeHtml(exam.topic)}` : ""}</p><div class="card-actions">${exam.status === "draft" ? `<button class="button small primary" data-action="edit-exam" data-id="${exam.id}">Edit draft</button>` : `<button class="button small primary" data-action="scores" data-id="${exam.id}">View scores</button>`}<button class="button small quiet" data-action="preview" data-id="${exam.id}">Preview</button><button class="text-button" data-action="print-exam" data-id="${exam.id}">Print / export</button>${exam.id !== "demo-exam" ? `<button class="text-button danger-text" data-action="delete-exam" data-id="${exam.id}">Delete</button>` : ""}</div></article>`).join("")}</div>` : `<div class="empty-state"><span>✦</span><h3>No exams just yet</h3><p>Create your first exam when you’re ready.</p></div>`;
    const scoreRows = submissions.length ? submissions.slice().reverse().map((submission) => {
      const student = data.users.find((user) => user.id === submission.userId);
      const exam = getExam(submission.examId, data);
      return student && exam ? `<div class="score-row"><button class="link-button" data-action="scores" data-id="${exam.id}"><strong>${escapeHtml(student.name)}</strong>, ${escapeHtml(exam.title)}</button><span>${submission.score}/${submission.total}</span></div>` : "";
    }).join("") : `<p class="muted">No submitted scores yet.</p>`;
    shell(`<div class="dashboard-head"><div><span class="eyebrow">TEACHER DASHBOARD</span><h1>Classroom</h1></div><button class="button primary" data-action="new-exam">＋ New exam</button></div>
      <div class="admin-dashboard-grid"><div class="admin-column">${pending.length ? `<section class="section-block demo-panel"><div class="section-title"><h2>Account requests</h2><span class="count-pill">${pending.length}</span></div>${requestRows}</section>` : ""}
        <section class="section-block demo-panel"><div class="section-title"><h2>Students</h2><span class="count-pill">${students.length}</span></div>${studentRows}</section></div>
        <div class="admin-column"><section class="section-block"><div class="section-title"><h2>Exams</h2></div>${examCards}</section></div>
        <div class="admin-column"><section class="section-block demo-panel"><div class="section-title"><h2>Scores</h2></div>${scoreRows}</section></div></div>`);
  }

  function renderStudent() {
    const data = getData();
    const user = getUser(data);
    const exams = data.exams.filter((exam) => exam.status === "published");
    const cards = exams.length ? `<div class="exam-grid">${exams.map((exam) => {
      const submission = getSubmission(exam.id, user.id, data);
      return `<article class="exam-card student-card"><div class="exam-card-top"><span class="subject-chip">${escapeHtml(exam.subject)}</span><span class="question-type">${exam.questions.length} questions</span></div><h3>${escapeHtml(exam.title)}</h3>${exam.instructions ? `<p>${escapeHtml(exam.instructions)}</p>` : ""}${submission ? `<div class="score-box"><span>Objective score</span><strong>${submission.score} / ${submission.total}</strong></div><span class="status submitted">Submitted</span>` : `<button class="button primary" data-action="take-exam" data-id="${exam.id}">Start exam →</button>`}</article>`;
    }).join("")}</div>` : `<div class="empty-state"><span>✦</span><h3>Nothing to take yet</h3><p>Published exams from your teacher will show up here.</p></div>`;
    shell(`<div class="dashboard-head"><div><span class="eyebrow">STUDENT SPACE</span><h1>Hello, ${escapeHtml(user.name.split(" ")[0])}!</h1><p>Choose an exam and give it your best.</p></div><div class="welcome-badge">✦ <span>You’ve got this!</span></div></div><section class="section-block"><div class="section-title"><div><h2>Your exams</h2><p>Published exams set by your teacher.</p></div></div>${cards}</section>`);
  }

  function questionEditor(question, index) {
    const options = letters.map((letter) => `<label>Option ${letter}<input name="option_${letter}" value="${escapeHtml(question.options?.[letter] || "")}" ${question.kind === "objective" ? "required" : "disabled"}></label>`).join("");
    return `<details class="question-admin"><summary><span class="q-number">${index + 1}</span><span>${escapeHtml(question.prompt)}</span><span class="question-type">${question.kind} · ${question.marks} mark${question.marks === 1 ? "" : "s"}</span></summary>
      <form class="question-form" data-form="edit-question" data-id="${question.id}"><label>Question<textarea name="prompt" rows="2" required>${escapeHtml(question.prompt)}</textarea></label>
        <div class="two-col"><label>Type<select name="kind"><option value="objective" ${question.kind === "objective" ? "selected" : ""}>Objective</option><option value="written" ${question.kind === "written" ? "selected" : ""}>Written</option></select></label><label>Marks<input name="marks" type="number" min="1" max="1000" value="${question.marks}" required></label></div>
        <div class="options-edit">${options}<label>Correct answer<select name="correct" ${question.kind === "objective" ? "required" : "disabled"}>${letters.map((letter) => `<option value="${letter}" ${question.correct === letter ? "selected" : ""}>${letter}</option>`).join("")}</select></label></div>
        <div class="row-actions"><button class="button small primary" type="submit">Save question</button><button class="text-button danger-text" type="button" data-action="delete-question" data-id="${question.id}">Delete question</button></div></form></details>`;
  }

  function renderEditor() {
    const data = getData();
    const exam = getExam(activeExamId, data);
    if (!exam) { screen = "admin"; renderAdmin(); return; }
    const isDraft = exam.status === "draft";
    const bank = data.exams.filter((item) => item.status === "published").flatMap((source) =>
      source.questions.map((question) => ({ ...question, sourceTitle: source.title })));
    const heading = `<a class="back-link" href="#" data-action="dashboard">← Dashboard</a><div class="page-heading"><span class="eyebrow">${exam.status.toUpperCase()} EXAM</span><h1>${escapeHtml(exam.title)}</h1><p>${escapeHtml(exam.subject)}${exam.topic ? ` · ${escapeHtml(exam.topic)}` : ""}</p></div>`;
    if (!isDraft) {
      shell(`${heading}<p class="notice">Published exams are read-only to preserve student attempts and scores.</p><button class="button quiet" data-action="preview" data-id="${exam.id}">Preview student view</button><button class="button quiet" data-action="print-exam" data-id="${exam.id}">Print / export</button>`);
      return;
    }
    const details = `<form class="panel compact-form" data-form="exam-details"><h2>Exam details</h2><div class="two-col"><label>Title<input name="title" value="${escapeHtml(exam.title)}" maxlength="160" required></label><label>Subject<input name="subject" value="${escapeHtml(exam.subject)}" maxlength="100" required></label></div><div class="two-col"><label>Topic<input name="topic" value="${escapeHtml(exam.topic)}"></label><label>Instructions<input name="instructions" value="${escapeHtml(exam.instructions)}"></label></div><button class="button small quiet" type="submit">Save details</button></form>`;
    const questions = exam.questions.length
      ? `<div class="question-list">${exam.questions.map(questionEditor).join("")}</div>`
      : `<p class="muted">Add a question below or copy one from the question bank.</p>`;
    const addQuestion = `<section class="panel form-panel"><h2>Add a question</h2><form data-form="add-question"><label>Question<textarea name="prompt" rows="3" required placeholder="Write the question here"></textarea></label><div class="two-col"><label>Type<select name="kind"><option value="objective">Objective</option><option value="written">Written</option></select></label><label>Marks<input name="marks" type="number" min="1" max="1000" value="1" required></label></div><div class="options-add">${letters.map((letter) => `<label>Option ${letter}<input name="option_${letter}" required></label>`).join("")}<label>Correct answer<select name="correct" required><option value="">Choose one</option>${letters.map((letter) => `<option value="${letter}">${letter}</option>`).join("")}</select></label></div><button class="button primary" type="submit">Add question</button></form></section>`;
    const questionBank = bank.length
      ? bank.map((question) => `<div class="bank-row"><p>${escapeHtml(question.prompt)}<small>${escapeHtml(question.sourceTitle)}</small></p><button class="button small quiet" data-action="copy-question" data-id="${question.id}">Copy</button></div>`).join("")
      : `<p class="muted">Publish an exam first to build your question bank.</p>`;
    const bankPanel = `<section class="panel form-panel"><h2>Question bank</h2><p class="muted">Reuse a question from a published exam.</p>${questionBank}</section>`;
    const publishBar = `<div class="publish-bar"><div><strong>Ready for your students?</strong><small>Published exams appear in student accounts.</small></div><button class="button quiet" data-action="preview" data-id="${exam.id}">Preview student view</button><button class="button primary" data-action="publish" data-id="${exam.id}">Approve & publish</button></div>`;
    shell(`${heading}${details}<section class="section-block"><div class="section-title"><div><h2>Questions <span class="count-pill">${exam.questions.length}</span></h2><p>Objective questions have four options and one correct answer.</p></div></div>${questions}</section><div class="editor-columns">${addQuestion}${bankPanel}</div>${publishBar}`);
  }

  function renderTake(preview = false) {
    const data = getData();
    const exam = getExam(activeExamId, data);
    if (!exam) { screen = preview ? "admin" : "student"; render(); return; }
    const answers = exam.questions.map((question, index) => `<fieldset class="panel question-card"><legend><span class="q-number">${index + 1}</span><span class="q-marks">${question.marks} mark${question.marks === 1 ? "" : "s"}</span></legend><h2>${escapeHtml(question.prompt)}</h2>${question.kind === "objective" ? `<div class="option-list">${letters.map((letter) => `<label class="option"><input type="radio" name="answer_${question.id}" value="${letter}" ${preview ? "disabled" : ""} required><span class="option-letter">${letter}</span><span>${escapeHtml(question.options[letter])}</span></label>`).join("")}</div>` : `<label class="written-answer"><span class="visually-hidden">Your written answer</span><textarea name="answer_${question.id}" rows="5" placeholder="Type your answer here…" ${preview ? "disabled" : ""}></textarea></label>`}</fieldset>`).join("");
    shell(`<a class="back-link" href="#" data-action="${preview ? "dashboard" : "student-dashboard"}">← ${preview ? "Back to dashboard" : "My exams"}</a><div class="page-heading"><span class="eyebrow">${escapeHtml(exam.subject)}${preview ? " · PREVIEW" : ""}</span><h1>${escapeHtml(exam.title)}</h1>${exam.instructions ? `<p>${escapeHtml(exam.instructions)}</p>` : ""}</div>
      ${preview ? `${answers}<p class="notice">This is a preview. Answers are not saved.</p>` : `<form class="exam-form" data-form="take-exam">${answers}<button class="button primary submit-exam" type="submit">Submit exam</button></form>`}`);
  }

  function renderScores() {
    const data = getData();
    const exam = getExam(activeExamId, data);
    if (!exam) { screen = "admin"; renderAdmin(); return; }
    const submissions = data.submissions.filter((submission) => submission.examId === exam.id);
    const rows = submissions.length ? submissions.map((submission) => {
      const student = data.users.find((user) => user.id === submission.userId);
      return student ? `<article class="submission-card"><div class="score-heading"><div><strong>${escapeHtml(student.name)}</strong><small>${escapeHtml(student.email)}</small></div><span class="score-pill">${submission.score} / ${submission.total}</span><time>${new Date(submission.submittedAt).toLocaleString()}</time></div><details><summary>View written answers and responses</summary><div class="response-list">${exam.questions.map((question) => `<div><strong>${escapeHtml(question.prompt)} ${question.kind === "written" ? `<span class="question-type">Written · ${question.marks} marks</span>` : ""}</strong><p>${escapeHtml(submission.answers[question.id] || "No answer provided.")}</p></div>`).join("")}</div></details></article>` : "";
    }).join("") : `<div class="empty-state"><span>✓</span><h3>No submissions yet</h3><p>Scores will appear when students finish this exam.</p></div>`;
    shell(`<a class="back-link" href="#" data-action="dashboard">← Dashboard</a><div class="dashboard-head"><div><span class="eyebrow">RESULTS</span><h1>${escapeHtml(exam.title)}</h1><p>Objective scores and student responses.</p></div><button class="button primary" data-action="download-scores" data-id="${exam.id}">Download scores CSV ↓</button></div>${rows}`);
  }

  function render() {
    const data = getData();
    const user = getUser(data);
    if (user?.role === "admin" && ["admin", "editor", "scores"].includes(screen)) {
      if (screen === "admin") renderAdmin();
      else if (screen === "editor") renderEditor();
      else renderScores();
      return;
    }
    if (user?.role === "student" && ["student", "take"].includes(screen)) {
      if (screen === "student") renderStudent();
      else renderTake(false);
      return;
    }
    if (screen === "register" || screen === "login" || screen === "teacher-login") renderAuth(screen);
    else renderHome();
  }

  function formValues(form) {
    return Object.fromEntries(new FormData(form).entries());
  }

  function questionFromForm(values) {
    const kind = values.kind === "written" ? "written" : "objective";
    const question = { id: makeId(), prompt: values.prompt.trim(), kind, marks: Number(values.marks) };
    if (kind === "objective") {
      question.options = Object.fromEntries(letters.map((letter) => [letter, values[`option_${letter}`].trim()]));
      question.correct = values.correct;
    }
    return question;
  }

  function download(name, content, type) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([content], { type }));
    link.download = name;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  function csvCell(value) {
    return `"${String(value ?? "").replace(/"/g, '""')}"`;
  }

  function downloadScores(examId) {
    const data = getData();
    const exam = getExam(examId, data);
    const rows = [["Student name", "Email", "Objective score", "Objective marks", "Submitted"]];
    data.submissions.filter((item) => item.examId === examId).forEach((submission) => {
      const student = data.users.find((user) => user.id === submission.userId);
      if (student) rows.push([student.name, student.email, submission.score, submission.total, submission.submittedAt]);
    });
    download(`${exam.title.replace(/[^a-z0-9-]+/gi, "-").toLowerCase()}-scores.csv`, `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}`, "text/csv;charset=utf-8");
  }

  function printExam(examId) {
    const exam = getExam(examId);
    if (!exam) return;
    const questions = exam.questions.map((question, index) => `<article><h3>${index + 1}. ${escapeHtml(question.prompt)} (${question.marks} marks)</h3>${question.kind === "objective" ? `<ol type="A">${letters.map((letter) => `<li>${escapeHtml(question.options[letter])}</li>`).join("")}</ol>` : `<p>Written response: ______________________________________</p>`}</article>`).join("");
    const popup = window.open("", "_blank");
    if (!popup) { setMessage("Allow pop-ups to print or export the exam."); render(); return; }
    popup.document.write(`<!doctype html><html><head><title>${escapeHtml(exam.title)}</title><style>body{font:16px Arial;max-width:760px;margin:40px auto;color:#222}article{padding:10px 0;border-bottom:1px solid #ddd}li{padding:4px}</style></head><body><h1>${escapeHtml(exam.title)}</h1><p>${escapeHtml(exam.subject)}${exam.topic ? ` · ${escapeHtml(exam.topic)}` : ""}</p>${questions}<h2>Teacher marking scheme</h2>${exam.questions.map((question, index) => question.kind === "objective" ? `<p>${index + 1}. ${question.correct}</p>` : `<p>${index + 1}. Written answer — ${question.marks} marks</p>`).join("")}<script>window.onload=()=>window.print()<\/script></body></html>`);
    popup.document.close();
  }

  app.addEventListener("click", (event) => {
    const link = event.target.closest("[data-screen]");
    if (link) {
      event.preventDefault();
      screen = link.dataset.screen;
      render();
      return;
    }
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const data = getData();
    const id = button.dataset.id;
    const exam = getExam(id, data);
    switch (button.dataset.action) {
      case "dashboard": screen = getUser(data)?.role === "admin" ? "admin" : "student"; break;
      case "student-dashboard": screen = "student"; break;
      case "logout": localStorage.removeItem(SESSION_KEY); screen = "home"; break;
      case "new-exam": activeExamId = ""; screen = "new-exam"; renderNewExam(); return;
      case "edit-exam": activeExamId = id; screen = "editor"; break;
      case "scores": activeExamId = id; screen = "scores"; break;
      case "preview": activeExamId = id; screen = "preview"; renderTake(true); return;
      case "take-exam": activeExamId = id; screen = "take"; break;
      case "print-exam": printExam(id); return;
      case "download-scores": downloadScores(id); return;
      case "approve": {
        const student = data.users.find((user) => user.id === id);
        if (student) { student.approved = true; saveData(data); setMessage(`${student.name} approved.`); }
        break;
      }
      case "reset-password": {
        const student = data.users.find((user) => user.id === id);
        if (student) {
          const password = window.prompt(`Set a temporary password for ${student.name} (at least 8 characters):`);
          if (password === null) return;
          if (password.length < 8) { setMessage("Password must contain at least 8 characters."); break; }
          student.password = password; saveData(data); setMessage(`Password updated for ${student.name}. Share it with them privately.`);
        }
        break;
      }
      case "remove-student": {
        const student = data.users.find((user) => user.id === id);
        if (student && window.confirm(`Remove ${student.name} and delete their answers and scores?`)) {
          data.users = data.users.filter((user) => user.id !== id);
          data.submissions = data.submissions.filter((submission) => submission.userId !== id);
          saveData(data); setMessage(`${student.name} removed.`);
        }
        break;
      }
      case "publish":
        if (!exam?.questions.length) { setMessage("Add at least one question before publishing."); break; }
        if (window.confirm("Publish this exam? Students will be able to take it.")) {
          exam.status = "published"; saveData(data); setMessage("Exam published.");
        }
        break;
      case "delete-exam":
        if (exam && window.confirm(`Delete "${exam.title}" and all submissions?`)) {
          data.exams = data.exams.filter((item) => item.id !== id);
          data.submissions = data.submissions.filter((item) => item.examId !== id);
          saveData(data); setMessage("Exam deleted.");
        }
        break;
      case "delete-question":
        if (exam && window.confirm("Delete this question?")) {
          exam.questions = exam.questions.filter((question) => question.id !== id);
          saveData(data); setMessage("Question deleted.");
        }
        break;
      case "copy-question": {
        const question = data.exams.filter((item) => item.status === "published").flatMap((item) => item.questions).find((item) => item.id === id);
        if (exam && question) { exam.questions.push({ ...question, id: makeId(), options: question.options ? { ...question.options } : undefined }); saveData(data); setMessage("Question copied to this draft."); }
        break;
      }
      case "reset":
        if (window.confirm("Reset this browser’s ExamMate demo data? This cannot be undone.")) {
          localStorage.removeItem(DATA_KEY); localStorage.removeItem(SESSION_KEY); screen = "home"; setMessage("Demo data reset.");
        }
        break;
      default: return;
    }
    render();
  });

  function renderNewExam() {
    shell(`<a class="back-link" href="#" data-action="dashboard">← Dashboard</a><div class="page-heading"><span class="eyebrow">NEW EXAM</span><h1>Set up your exam.</h1><p>Start with the details. You can add questions next.</p></div><form class="panel form-panel" data-form="new-exam"><label>Exam title<input name="title" placeholder="e.g. Our Environment — Term 2" required maxlength="160"></label><div class="two-col"><label>Subject<input name="subject" placeholder="e.g. Science" required maxlength="100"></label><label>Topic <span class="optional">(optional)</span><input name="topic" placeholder="e.g. Plants and animals"></label></div><label>Instructions <span class="optional">(optional)</span><textarea name="instructions" rows="3" placeholder="Tell students what they need to know."></textarea></label><button class="button primary" type="submit">Create draft →</button></form>`);
  }

  app.addEventListener("change", (event) => {
    if (event.target.name !== "kind") return;
    const form = event.target.closest("form");
    if (!form) return;
    const written = event.target.value === "written";
    form.querySelectorAll(".options-edit input, .options-edit select, .options-add input, .options-add select").forEach((field) => {
      field.disabled = written;
      field.required = !written;
    });
  });

  app.addEventListener("submit", (event) => {
    const form = event.target.closest("form[data-form]");
    if (!form) return;
    event.preventDefault();
    const values = formValues(form);
    const data = getData();
    switch (form.dataset.form) {
      case "auth": {
        const email = values.email.trim().toLowerCase();
        if (form.dataset.mode === "register") {
          if (values.password.length < 8) { setMessage("Password must contain at least 8 characters."); render(); return; }
          if (data.users.some((user) => user.email === email)) { setMessage("An account already uses that email."); render(); return; }
          data.users.push({ id: makeId(), name: values.name.trim(), email, password: values.password, role: "student", approved: false });
          saveData(data); screen = "login"; setMessage("Account request sent. Your teacher must approve it before you can sign in."); render(); return;
        }
        const user = data.users.find((item) => item.email === email && item.password === values.password && item.role === (form.dataset.mode === "teacher-login" ? "admin" : "student"));
        if (!user) { setMessage("Email or password is incorrect."); render(); return; }
        if (!user.approved) { setMessage("Your account is awaiting teacher approval."); render(); return; }
        localStorage.setItem(SESSION_KEY, user.id);
        screen = user.role === "admin" ? "admin" : "student"; render(); return;
      }
      case "new-exam": {
        const exam = { id: makeId(), title: values.title.trim(), subject: values.subject.trim(), topic: values.topic.trim(), instructions: values.instructions.trim(), status: "draft", questions: [] };
        data.exams.push(exam); saveData(data); activeExamId = exam.id; screen = "editor"; setMessage("Draft created."); render(); return;
      }
      case "exam-details": {
        const exam = getExam(activeExamId, data);
        if (!exam || exam.status !== "draft") return;
        exam.title = values.title.trim(); exam.subject = values.subject.trim(); exam.topic = values.topic.trim(); exam.instructions = values.instructions.trim();
        saveData(data); setMessage("Exam details saved."); render(); return;
      }
      case "add-question": {
        const exam = getExam(activeExamId, data);
        if (!exam || exam.status !== "draft") return;
        exam.questions.push(questionFromForm(values)); saveData(data); setMessage("Question added."); render(); return;
      }
      case "edit-question": {
        const exam = getExam(activeExamId, data);
        const question = exam?.questions.find((item) => item.id === form.dataset.id);
        if (!question || exam.status !== "draft") return;
        const replacement = questionFromForm(values);
        replacement.id = question.id;
        Object.assign(question, replacement);
        saveData(data); setMessage("Question saved."); render(); return;
      }
      case "take-exam": {
        const user = getUser(data);
        const exam = getExam(activeExamId, data);
        if (!user || !exam || exam.status !== "published" || getSubmission(exam.id, user.id, data)) { screen = "student"; setMessage("This exam is no longer available."); render(); return; }
        const answers = {};
        exam.questions.forEach((question) => { answers[question.id] = String(values[`answer_${question.id}`] || "").trim(); });
        const objectiveQuestions = exam.questions.filter((question) => question.kind === "objective");
        const score = objectiveQuestions.reduce((total, question) => total + (answers[question.id] === question.correct ? question.marks : 0), 0);
        const total = objectiveQuestions.reduce((sum, question) => sum + question.marks, 0);
        data.submissions.push({ id: makeId(), examId: exam.id, userId: user.id, answers, score, total, submittedAt: new Date().toISOString() });
        saveData(data); screen = "student"; setMessage(`Exam submitted. Your objective score is ${score} out of ${total}.`); render(); return;
      }
      default: return;
    }
  });

  render();
})();
