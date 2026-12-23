(() => {
  "use strict";

  const letters = ["A", "B", "C", "D"];
  const app = document.getElementById("app");
  let user = null;
  let screen = "home";
  let activeExamId = "";
  let viewedId = "";
  let message = "";
  let errorMessage = "";
  let adminData = null;
  let teacherData = null;
  let studentData = null;
  let scoreData = null;
  let bank = [];
  let chat = { contacts: [], activeId: "", thread: null };

  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
  const examById = (examId) => teacherData?.exams.find((exam) => exam.id === examId)
    || studentData?.exams.find((exam) => exam.id === examId);

  async function api(url, options = {}) {
    let response;
    try {
      response = await fetch(url, {
        credentials: "same-origin",
        ...options,
        headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers },
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
    } catch {
      throw new Error("No connection. Check your internet and try again.");
    }
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw Object.assign(new Error(result?.error || "The server did not answer. Wait a moment and try again."), { status: response.status });
    return result;
  }

  // Shows a message without redrawing the page, so nothing typed or ticked is lost.
  function flash(text, kind = "error") {
    const page = app.querySelector(".page");
    if (!page) return;
    page.querySelectorAll(":scope > .flash").forEach((item) => item.remove());
    const box = document.createElement("div");
    box.className = `flash ${kind}`;
    box.setAttribute("role", kind === "error" ? "alert" : "status");
    box.textContent = text;
    page.prepend(box);
    box.scrollIntoView({ block: "center" });
  }

  async function fail(error) {
    // Tabs share one sign-in, so another tab may have signed out or changed account.
    if (user && (error.status === 401 || (error.status === 403 && error.message.includes("permission")))) {
      try {
        user = (await api("/api/session")).user;
        adminData = null; teacherData = null; studentData = null;
        screen = user ? user.role : "home";
        errorMessage = user ? `This browser is now signed in as ${user.name}. Sign out and sign in again to use another account.` : "You were signed out. Please sign in again.";
        await render();
        return;
      } catch {}
    }
    flash(error.message);
  }

  // Forms and buttons still waiting for the server, so a second tap does nothing.
  const busy = new Set();
  const answering = () => screen === "take" && Boolean(app.querySelector(".exam-form input:checked") || [...app.querySelectorAll(".exam-form textarea")].some((field) => field.value.trim()));
  window.addEventListener("beforeunload", (event) => {
    if (!answering()) return;
    event.preventDefault();
    event.returnValue = "";
  });

  const banner = `<img class="logo-banner" src="static/logo-banner.jpg" width="1244" height="450" alt="Excel Montessori Centre. EMC Exam Mate, your ultimate study partner">`;

  const sourceFields = `<label>Type or paste questions or notes <span class="optional">(optional)</span><textarea name="text" rows="6" maxlength="60000"></textarea></label><label>Or upload a PDF or Word file to get 30 objective and 20 written questions <span class="optional">(up to 8 MB)</span><input name="file" type="file" accept=".docx,.pdf"></label>`;

  async function draftRequest(values, examId, notify) {
    const file = values.file;
    const request = { topic: values.topic, text: values.text, examId };
    if (file?.size) {
      if (file.size > 8 * 1024 * 1024) throw new Error("Choose a file of up to 8 MB.");
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = () => reject(new Error("The file could not be read."));
        reader.readAsDataURL(file);
      });
      request.file = { name: file.name, data };
    }
    await notify(file?.size ? "Writing 30 objective and 20 written questions. This can take a few minutes, so keep this page open." : "Generating questions. This can take a minute or two.");
    return api("/api/teacher/ai-draft", { method: "POST", body: request });
  }

  const summarise = (questions) => {
    const objective = questions.filter((question) => question.kind === "objective").length;
    return `${objective} objective and ${questions.length - objective} written questions`;
  };

  // Where a paper stands: the AI marks first, then the teacher approves.
  const paperState = (submission, exam) => {
    if (!exam.questions.some((question) => question.kind === "written")) return "done";
    if (submission.reviewedAt) return "done";
    return submission.marking === "pending" ? "marking" : submission.marking === "ready" ? "review" : "unmarked";
  };

  function paperScore(submission, exam) {
    const written = exam.questions.filter((question) => question.kind === "written");
    const got = written.reduce((sum, question) => sum + (submission.written?.[question.id]?.marks || 0), 0);
    const max = written.reduce((sum, question) => sum + question.marks, 0);
    return { got, max, score: submission.score + got, total: submission.total + max };
  }

  const partScores = (submission, exam) => {
    if (!exam.questions.some((question) => question.kind === "written")) return { objective: `${submission.score}/${submission.total}`, written: "—" };
    const paper = paperScore(submission, exam);
    const marked = ["done", "review"].includes(paperState(submission, exam));
    return { objective: `${submission.score}/${submission.total}`, written: marked ? `${paper.got}/${paper.max}` : "—" };
  };

  function scoreLabel(submission, exam) {
    const state = paperState(submission, exam);
    if (state === "marking") return "AI is marking…";
    if (state === "unmarked") return "Needs marking";
    const { score, total } = paperScore(submission, exam);
    return `${score}/${total}${state === "review" ? " · to review" : ""}`;
  }

  // The teacher's to-do list, most urgent first.
  function nextSteps() {
    const steps = [];
    const step = (text, action, id, label) => steps.push(`<li><span>${text}</span><button class="button small primary" data-action="${action}" data-id="${id}">${label}</button></li>`);
    for (const exam of teacherData.exams) {
      const papers = teacherData.submissions.filter((item) => item.examId === exam.id);
      const count = (state) => papers.filter((item) => paperState(item, exam) === state).length;
      const toReview = count("review") + count("unmarked");
      const name = escapeHtml(exam.title);
      if (toReview) step(`Review ${toReview} paper${toReview === 1 ? "" : "s"} in <strong>${name}</strong>, change any mark you disagree with, then give feedback.`, "scores", exam.id, "Review");
      else if (count("marking")) step(`The AI is marking <strong>${name}</strong>. This page updates when it is ready.`, "scores", exam.id, "Look");
      if (exam.status === "draft") step(exam.questions.length ? `Read through the questions and answers in <strong>${name}</strong>, then publish it to your students.` : `Add questions to <strong>${name}</strong> by uploading a PDF.`, "edit-exam", exam.id, exam.questions.length ? "Check questions" : "Upload PDF");
    }
    if (!teacherData.exams.length) step("Create your first exam by uploading a PDF of your lesson.", "new-exam", "", "New exam");
    return `<section class="section-block dashboard-panel next-steps"><div class="section-title"><h2>What to do next</h2></div>${steps.length ? `<ol>${steps.join("")}</ol>` : `<p class="muted">Nothing is waiting for you.</p>`}</section>`;
  }

  const themeLabel = () => document.documentElement.dataset.theme === "light" ? "Dark mode" : "White mode";

  function setTheme(mode) {
    document.documentElement.dataset.theme = mode;
    try { localStorage.setItem("theme", mode); } catch {}
    document.querySelector('meta[name="theme-color"]').content = mode === "light" ? "#ffffff" : "#0b1127";
  }

  try { if (localStorage.getItem("theme") === "light") setTheme("light"); } catch {}

  // Switches colours in place, so nothing typed into a form is lost.
  app.addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-theme-toggle]");
    if (!toggle) return;
    setTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
    toggle.textContent = themeLabel();
  });

  // Installing puts Exam Mate on the home screen, where it opens in its own window.
  const installed = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  // iPhones and iPads have no install prompt, so they are told where the option is.
  const appleTouch = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  let installPrompt = null;
  const canInstall = () => !installed && Boolean(installPrompt || appleTouch);
  const installButton = (classes) => `<button type="button" class="${classes}" data-install ${canInstall() ? "" : "hidden"}>Install app</button>`;
  const showInstall = () => app.querySelectorAll("[data-install]").forEach((button) => { button.hidden = !canInstall(); });
  window.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); installPrompt = event; showInstall(); });
  window.addEventListener("appinstalled", () => { installPrompt = null; showInstall(); });
  app.addEventListener("click", async (event) => {
    if (!event.target.closest("[data-install]")) return;
    if (!installPrompt) return window.alert("To install Exam Mate: tap the Share button in your browser, then \"Add to Home Screen\".");
    const prompt = installPrompt;
    installPrompt = null;
    await prompt.prompt();
    showInstall();
  });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});

  // Each screen gets a history entry, so the phone's back button goes back a screen instead of closing the app.
  const currentView = () => ({ who: user?.id || "", screen, activeExamId, viewedId, chatId: chat.activeId, scoresId: screen === "scores" ? scoreData.exam.id : "" });
  function remember() {
    const view = currentView();
    const last = history.state;
    // Signing in or out replaces the entry, so back never returns to a sign-in page or someone else's screen.
    if (!last || last.who !== view.who) history.replaceState(view, "");
    else if (Object.keys(view).some((key) => view[key] !== last[key])) history.pushState(view, "");
  }
  window.addEventListener("popstate", async (event) => {
    const view = event.state;
    if (!view) return;
    if (view.who !== (user?.id || "")) return history.back();
    if (answering() && !window.confirm("Leave the exam? Your answers are kept on this device until you submit.")) return history.pushState(currentView(), "");
    try {
      ({ screen, activeExamId, viewedId } = view);
      if (screen === "scores") scoreData = await api(`/api/teacher/exams/${view.scoresId}/scores`);
      else if (user) await refresh();
      if (screen === "messages") { chat = { ...chat, activeId: view.chatId, thread: null }; await loadChat(); }
      // A paper that has been handed in can't be opened again.
      if (screen === "take" && studentData.submissions.some((item) => item.examId === activeExamId)) screen = "student";
      // The browser is already on this entry; keep it in step so nothing new is pushed.
      history.replaceState(currentView(), "");
      await render();
    } catch (error) {
      await fail(error);
    }
  });

  function shell(content) {
    const theme = user?.role === "admin" ? "admin-theme" : "student-theme";
    const dashboard = user?.role === "admin" ? "Administration" : user?.role === "teacher" ? "Teacher dashboard" : "My exams";
    const navigation = user
      ? `<a href="#" data-action="dashboard">${dashboard}</a>${screen === "take" ? "" : `<a href="#" data-action="messages">Messages <span class="unread" data-unread ${unreadTotal() ? "" : "hidden"}>${unreadTotal()}</span></a>`}<button class="nav-button" data-action="logout">Sign out</button>`
      : screen === "home"
        ? `<a href="#" data-screen="student-login">Student sign in</a><a href="#" data-screen="teacher-login">Teacher sign in</a><a href="#" data-screen="admin-login">Admin sign in</a>`
        : `<a href="#" data-screen="student-login">Student sign in</a><a href="#" data-screen="teacher-login">Teacher sign in</a>`;
    app.innerHTML = `<header class="topbar ${theme}"><a class="brand" href="#" data-screen="home"><img class="brand-crest" src="static/logo-crest.png" alt="Excel Montessori Centre"> EMC Exam Mate</a><nav>${navigation}<button class="nav-button theme-toggle" type="button" data-theme-toggle>${themeLabel()}</button></nav></header><main class="page">${message ? `<div class="flash success" role="status">${escapeHtml(message)}</div>` : ""}${errorMessage ? `<div class="flash error" role="alert">${escapeHtml(errorMessage)}</div>` : ""}${content}</main><footer class="footer">EMC Exam Mate <span>•</span> Made for Ghanaian classrooms ${installButton("text-button")}</footer>`;
    remember();
    message = "";
    errorMessage = "";
    restoreDrafts();
    app.querySelector(".flash")?.scrollIntoView({ block: "center" });
  }

  // Whatever someone types or ticks is kept on this device until it is saved, so a redraw,
  // a lost connection or a sign-out does not erase it. Passwords are never kept.
  const draftKey = (form) => {
    const type = form.dataset.form;
    const target = form.dataset.id || form.dataset.role || (type === "take-exam" || type === "exam-details" || type === "add-question" || type === "ai-draft" ? activeExamId : "");
    return `draft:${user.id}:${type}:${target}`;
  };
  const draftFields = (form) => [...form.elements].filter((field) => field.name && !["password", "file"].includes(field.type) && field.name !== "password");
  const fieldChanged = (field) => field.type === "radio" ? field.checked !== field.defaultChecked
    : field.tagName === "SELECT" ? field.selectedIndex !== Math.max(0, [...field.options].findIndex((option) => option.defaultSelected))
    : field.value !== field.defaultValue;

  function saveDraft(form) {
    if (!user || !form?.dataset.form || form.dataset.form === "auth") return;
    const entered = Object.fromEntries(draftFields(form).filter((field) => fieldChanged(field) && (field.type !== "radio" || field.checked)).map((field) => [field.name, field.value]));
    try {
      if (Object.keys(entered).length) localStorage.setItem(draftKey(form), JSON.stringify(entered));
      else localStorage.removeItem(draftKey(form));
    } catch {}
  }

  function clearDraft(key) {
    try { localStorage.removeItem(key); } catch {}
  }

  function restoreDrafts() {
    if (!user) return;
    for (const form of app.querySelectorAll("form[data-form]")) {
      let entered = null;
      try { entered = JSON.parse(localStorage.getItem(draftKey(form))); } catch {}
      if (!entered) continue;
      for (const field of draftFields(form)) {
        if (!(field.name in entered)) continue;
        if (field.type === "radio") field.checked = field.value === entered[field.name];
        else field.value = entered[field.name];
      }
      // Only once everything is back, so showing the right boxes cannot save a half-filled form.
      form.querySelector('[name="kind"]')?.dispatchEvent(new Event("change", { bubbles: true }));
      if (["edit-question", "exam-details", "review"].includes(form.dataset.form)) {
        form.insertAdjacentHTML("afterbegin", `<p class="notice">What you typed here is not saved yet. Press the save button to keep it.</p>`);
        for (let box = form.closest("details"); box; box = box.parentElement.closest("details")) box.open = true;
      }
    }
  }

  app.addEventListener("input", (event) => saveDraft(event.target.closest("form")));
  app.addEventListener("change", (event) => saveDraft(event.target.closest("form")));

  const unreadTotal = () => chat.contacts.reduce((sum, contact) => sum + contact.unread, 0);
  const resetChat = () => { chat = { contacts: [], activeId: "", thread: null }; };
  const roleName = { admin: "Administrator", teacher: "Teacher", student: "Student" };
  const when = (iso) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  const contactItems = () => chat.contacts.map((contact) => `<button type="button" class="chat-contact${contact.id === chat.activeId ? " active" : ""}" data-action="open-chat" data-id="${contact.id}"><strong>${escapeHtml(contact.name)}</strong>${contact.unread ? `<span class="unread">${contact.unread}</span>` : ""}<small>${contact.last ? `${contact.last.mine ? "You: " : ""}${escapeHtml(contact.last.text)}` : roleName[contact.role]}</small></button>`).join("");
  const bubbles = () => chat.thread.messages.map((item) => `<div class="bubble${item.mine ? " mine" : ""}"><p>${escapeHtml(item.text)}</p><small>${when(item.sentAt)}${item.mine && item.read ? " · Read" : ""}</small></div>`).join("") || `<p class="muted">No messages yet. Say hello.</p>`;

  function renderMessages() {
    const thread = chat.thread;
    const empty = user.role === "student" ? "You can message your teacher once the administrator assigns one to you." : user.role === "admin" ? "Create a teacher account to start messaging." : "There is nobody to message yet.";
    const conversation = thread
      ? `<header class="chat-head"><button type="button" class="text-button chat-back" data-action="messages">← All chats</button><strong>${escapeHtml(thread.contact.name)}</strong><span class="muted">${roleName[thread.contact.role]}</span></header><div class="chat-log" aria-live="polite">${bubbles()}</div><form class="chat-form" data-form="message" data-id="${thread.contact.id}"><textarea name="text" rows="2" maxlength="1000" required aria-label="Message" placeholder="Write a message…"></textarea><button class="button primary" type="submit">Send</button></form>`
      : `<p class="muted chat-empty">Choose a name to start chatting.</p>`;
    shell(`<div class="page-heading"><span class="eyebrow">MESSAGES</span><h1>Messages</h1></div>${chat.contacts.length ? `<section class="panel chat${thread ? " open" : ""}"><div class="chat-contacts">${contactItems()}</div><div class="chat-thread">${conversation}</div></section>` : `<div class="empty-state"><h3>No one to message yet</h3><p>${empty}</p></div>`}`);
    scrollChat();
  }

  function scrollChat() {
    const log = app.querySelector(".chat-log");
    if (log) log.scrollTop = log.scrollHeight;
  }

  // Redraws only the badge, the names and the messages, so a half-written message stays put.
  function paintChat() {
    const badge = app.querySelector("nav [data-unread]");
    if (badge) { badge.textContent = unreadTotal(); badge.hidden = !unreadTotal(); }
    if (screen !== "messages") return;
    const list = app.querySelector(".chat-contacts");
    if (list) list.innerHTML = contactItems();
    const log = app.querySelector(".chat-log");
    if (!log || !chat.thread) return;
    const html = bubbles();
    if (log.dataset.html === html) return;
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    log.innerHTML = html;
    log.dataset.html = html;
    if (atEnd) scrollChat();
  }

  async function loadChat() {
    const owner = user?.id;
    const activeId = chat.activeId;
    let { contacts } = await api("/api/messages");
    let thread = null;
    if (screen === "messages" && activeId && contacts.some((contact) => contact.id === activeId)) {
      thread = await api(`/api/messages/${activeId}`);
      if (!document.hidden && contacts.some((contact) => contact.id === activeId && contact.unread)) {
        await api(`/api/messages/${activeId}/read`, { method: "POST", body: {} });
        contacts = contacts.map((contact) => contact.id === activeId ? { ...contact, unread: 0 } : contact);
      }
    }
    // The answer is stale if someone else signed in or another chat was opened meanwhile.
    if (user?.id !== owner || chat.activeId !== activeId) return;
    chat = { contacts, activeId: thread ? activeId : "", thread };
  }

  let checking = false;
  async function checkMessages() {
    if (checking || !user || document.hidden || screen === "take") return;
    checking = true;
    try {
      const open = chat.thread?.contact.id;
      await loadChat();
      // The person was moved or removed while their chat was open.
      if (screen === "messages" && open && !chat.activeId) await render();
      else paintChat();
    } catch {}
    checking = false;
  }
  setInterval(checkMessages, 4000);

  app.addEventListener("keydown", (event) => {
    // On a computer Enter sends; on a phone it starts a new line.
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || !event.target.closest(".chat-form") || !window.matchMedia("(pointer: fine)").matches) return;
    event.preventDefault();
    event.target.form.requestSubmit();
  });

  function home() {
    shell(`<div class="slogan-track">${slogan}</div><section class="cover">${banner}<div class="actions"><a class="button primary" href="#" data-screen="student-login">Student sign in</a><a class="button quiet" href="#" data-screen="teacher-login">Teacher sign in</a>${installButton("button quiet")}</div></section><section class="hero"><div class="hero-copy"><span class="eyebrow">A brighter way to prepare</span><h1>Ready to show<br>what you know?</h1><p>Practice, learn, and take your exams with confidence. Made for basic schools in Ghana.</p><div class="actions"><a class="button primary" href="#" data-screen="student-login">Student sign in</a><a class="button quiet" href="#" data-screen="teacher-login">Teacher sign in</a></div><p class="form-note">Your school administrator provides your account details.</p></div><div class="hero-art" aria-hidden="true"><div class="spark">✦</div><div class="paper-card"><div class="paper-heading">TODAY'S GOAL</div><div class="paper-check">✓</div><strong>Do your best!</strong><span>One question at a time</span><div class="paper-lines"></div></div></div></section><section class="feature-row"><div><span class="feature-icon coral">✦</span><strong>Practice at your pace</strong><small>Clear questions, no surprises.</small></div><div><span class="feature-icon yellow">✓</span><strong>See how you did</strong><small>Get your score and see what to fix.</small></div><div><span class="feature-icon teal">♡</span><strong>Made for learners</strong><small>Simple, friendly, and phone-ready.</small></div></section>`);
  }

  const slogan = `<p class="slogan" aria-label="We are the best and our work will prove it">${"WE ARE THE BEST AND OUR WORK WILL PROVE IT.".split(" ").map((word, index) => `<span aria-hidden="true" style="--i:${index}">${word}</span>`).join(" ")}</p>`;

  function auth(mode) {
    const adminMode = mode === "admin-login";
    const teacherMode = mode === "teacher-login";
    const roleLabel = adminMode ? "ADMINISTRATOR" : teacherMode ? "TEACHER" : "STUDENT";
    shell(`${slogan}${banner}<section class="auth-wrap"><div class="auth-intro"><span class="eyebrow">${roleLabel} SIGN IN</span><h1>${adminMode ? "Administrator sign in." : teacherMode ? "Teacher sign in." : "Welcome back!"}</h1><p>${adminMode ? "Manage staff accounts and student assignments." : teacherMode ? "Create exams for the students assigned to you." : "Sign in to find your published exams."}</p></div><form class="panel auth-form" data-form="auth" data-mode="${mode}"><label>Email address<input name="email" type="email" autocomplete="username" maxlength="254" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label><button class="button primary full" type="submit">${adminMode ? "Sign in to administration" : teacherMode ? "Sign in as teacher" : "Student sign in"}</button><p class="auth-switch"><a href="#" data-screen="${adminMode ? "teacher-login" : "student-login"}">Return to ${adminMode ? "teacher" : "student"} sign in</a></p></form></section>`);
  }

  async function refresh() {
    if (user?.role === "admin") adminData = await api("/api/admin/dashboard");
    else if (user?.role === "teacher") teacherData = await api("/api/teacher/dashboard");
    else if (user?.role === "student") studentData = await api("/api/student/dashboard");
  }

  function accountForm(role) {
    const teachers = adminData.teachers;
    return `<section class="panel form-panel"><h2>Create ${role} account</h2><form data-form="create-account" data-role="${role}"><label>Full name<input name="name" autocomplete="name" required maxlength="100"></label>${role === "student" ? `<label>Assign teacher<select name="teacherId"><option value="">Unassigned</option>${teachers.map((teacher) => `<option value="${teacher.id}">${escapeHtml(teacher.name)}</option>`).join("")}</select></label>` : ""}<label>Password<input name="password" type="text" autocomplete="off" minlength="8" maxlength="128" placeholder="At least 8 characters, or leave blank"></label><button class="button primary" type="submit">Create account</button><p class="form-note">The email is made from the name, for example Ama Mensah becomes amamensah@excelmontessori.edu. The password stays the same until you change it.</p></form></section>`;
  }

  function signInSheet() {
    const rows = adminData.students.map((student) => `<tr><td data-label="Student"><span>${escapeHtml(student.name)}</span></td><td data-label="Email"><span>${escapeHtml(student.email)}</span></td><td data-label="Password"><span>${student.password ? `<code>${escapeHtml(student.password)}</code>` : `<button class="text-button" data-action="reset-password" data-id="${student.id}">Set password to show it</button>`}</span></td></tr>`).join("");
    return `<section class="section-block panel sign-in-sheet"><h2>Student emails and passwords</h2>${rows ? `<div class="table-scroll"><table><thead><tr><th>Student</th><th>Email</th><th>Password</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="muted">Create a student account to see it here.</p>`}</section>`;
  }

  const adminExam = (examId) => adminData.exams.find((exam) => exam.id === examId);
  const table = (headings, rows, empty) => rows.length ? `<div class="table-scroll"><table><thead><tr>${headings.map((heading) => `<th>${heading}</th>`).join("")}</tr></thead><tbody>${rows.map((cells) => `<tr>${cells.map((value, index) => `<td data-label="${headings[index]}"><span>${value}</span></td>`).join("")}</tr>`).join("")}</tbody></table></div>` : `<p class="muted">${empty}</p>`;
  const tableSection = (title, content) => `<section class="section-block panel sign-in-sheet"><h2>${title}</h2>${content}</section>`;
  const viewButton = (action, id) => `<button class="button small quiet" data-action="${action}" data-id="${id}">View page</button>`;

  // Averages only count papers that are fully marked.
  function performance() {
    const rows = adminData.students.map((student) => {
      const papers = adminData.submissions.filter((item) => item.userId === student.id);
      const marked = papers.filter((item) => paperState(item, adminExam(item.examId)) === "done").map((item) => paperScore(item, adminExam(item.examId))).filter((paper) => paper.total);
      const average = marked.length ? `${Math.round(marked.reduce((sum, paper) => sum + paper.score / paper.total, 0) / marked.length * 100)}%` : "—";
      const waiting = papers.filter((item) => paperState(item, adminExam(item.examId)) !== "done").length;
      return [escapeHtml(student.name), escapeHtml(student.teacherName), papers.length, average, waiting, viewButton("view-student", student.id)];
    });
    return tableSection("Student performance", table(["Student", "Teacher", "Exams taken", "Average", "Waiting for marking", ""], rows, "Create a student account to see performance."));
  }

  function teacherWork() {
    const rows = adminData.teachers.map((teacher) => {
      const exams = adminData.exams.filter((exam) => exam.ownerId === teacher.id);
      return [escapeHtml(teacher.name), teacher.studentCount, exams.filter((exam) => exam.status === "published").length, exams.filter((exam) => exam.status === "draft").length, viewButton("view-teacher", teacher.id)];
    });
    return tableSection("Teachers’ work", table(["Teacher", "Students", "Published exams", "Drafts", ""], rows, "Create a teacher account to see their work."));
  }

  const adminHeading = (label, name, text) => `<a class="back-link" href="#" data-action="dashboard">← Administration</a><div class="page-heading"><span class="eyebrow">${label}</span><h1>${escapeHtml(name)}</h1><p>${text}</p></div>`;

  function adminTeacherPage() {
    const teacher = adminData.teachers.find((item) => item.id === viewedId);
    if (!teacher) { screen = "admin"; admin(); return; }
    const exams = adminData.exams.filter((exam) => exam.ownerId === teacher.id);
    const examList = exams.map((exam) => `<details class="question-admin"><summary><span>${escapeHtml(exam.title)} · ${escapeHtml(exam.subject)}</span><span class="question-type">${exam.status} · ${exam.questions.length} questions</span></summary><div class="response-list">${exam.questions.map((question, index) => `<div><strong>${index + 1}. ${escapeHtml(question.prompt)}</strong><p>${question.kind === "objective" ? letters.map((letter) => `${letter}. ${escapeHtml(question.options[letter])}`).join(" · ") + ` — Answer: ${question.correct}` : `Model answer: ${escapeHtml(question.answer || "none")}`}</p></div>`).join("") || `<p class="muted">No questions yet.</p>`}</div></details>`).join("") || `<p class="muted">No exams yet.</p>`;
    const students = adminData.students.filter((student) => student.teacherId === teacher.id).map((student) => [escapeHtml(student.name), escapeHtml(student.email), viewButton("view-student", student.id)]);
    const results = adminData.submissions.filter((item) => exams.some((exam) => exam.id === item.examId)).map((item) => [escapeHtml(item.student.name), escapeHtml(adminExam(item.examId).title), scoreLabel(item, adminExam(item.examId))]);
    shell(`${adminHeading("TEACHER PAGE", teacher.name, escapeHtml(teacher.email))}<section class="section-block"><div class="section-title"><h2>Exams</h2></div><div class="question-list">${examList}</div></section>${tableSection("Students", table(["Student", "Email", ""], students, "No students assigned."))}${tableSection("Results", table(["Student", "Exam", "Score"], results, "No exams submitted yet."))}`);
  }

  function adminStudentPage() {
    const student = adminData.students.find((item) => item.id === viewedId);
    if (!student) { screen = "admin"; admin(); return; }
    const papers = adminData.submissions.filter((item) => item.userId === student.id);
    // What the student sees now, plus anything they did under an earlier teacher.
    const exams = adminData.exams.filter((exam) => papers.some((item) => item.examId === exam.id) || (exam.ownerId === student.teacherId && exam.status === "published"));
    const cards = exams.map((exam) => {
      const paper = papers.find((item) => item.examId === exam.id);
      const questions = exam.questions.map((question, index) => {
        const given = paper?.answers[question.id];
        const mark = paper?.written?.[question.id];
        let detail;
        if (question.kind === "objective") {
          const options = letters.map((letter) => `${letter}. ${escapeHtml(question.options[letter])}${given === letter ? " <strong>(student’s answer)</strong>" : ""}${question.correct === letter ? " ✓" : ""}`).join("<br>");
          const verdict = !paper ? "" : given === question.correct ? `Correct · ${question.marks}/${question.marks}` : `${given ? "Wrong" : "No answer"} · 0/${question.marks}`;
          detail = `<p>${options}</p>${verdict ? `<p>${verdict}</p>` : ""}`;
        } else {
          detail = `${paper ? `<p class="pupil-answer">${escapeHtml(given || "No answer")}</p>` : ""}<p class="muted">Model answer: ${escapeHtml(question.answer || "none")}</p>${mark ? `<p>${mark.marks}/${question.marks}${paper.reviewedAt ? "" : " (suggested by AI)"}${mark.feedback ? ` · ${escapeHtml(mark.feedback)}` : ""}</p>` : ""}`;
        }
        return `<div><strong>${index + 1}. ${escapeHtml(question.prompt)}</strong>${detail}</div>`;
      }).join("");
      const answers = `<details><summary>${paper ? "Go through the answers" : "Go through the questions"}</summary><div class="response-list">${questions}</div></details>`;
      return `<article class="submission-card"><div class="score-heading"><div><strong>${escapeHtml(exam.title)}</strong><small>${escapeHtml(exam.subject)}</small></div><span class="score-pill">${paper ? scoreLabel(paper, exam) : "Not taken"}</span>${paper ? `<time>${new Date(paper.submittedAt).toLocaleString()}</time>` : ""}</div>${answers}</article>`;
    }).join("") || `<div class="empty-state"><h3>No exams yet</h3><p>Exams published by their teacher will show here.</p></div>`;
    shell(`${adminHeading("STUDENT PAGE", student.name, `${escapeHtml(student.email)} · Teacher: ${escapeHtml(student.teacherName)}`)}${cards}`);
  }

  function admin() {
    const teacherRows = adminData.teachers.length ? adminData.teachers.map((teacher) => `<div class="student-row"><div><strong>${escapeHtml(teacher.name)}</strong><span>${escapeHtml(teacher.email)} · ${teacher.studentCount} assigned students</span></div><div class="row-actions"><button class="text-button" data-action="reset-password" data-id="${teacher.id}">Change password</button><button class="text-button danger-text" data-action="remove-account" data-id="${teacher.id}" data-role="teacher">Remove</button></div></div>`).join("") : `<p class="muted">Create a teacher account before assigning students.</p>`;
    const studentRows = adminData.students.length ? adminData.students.map((student) => `<div class="student-row admin-student-row"><div><strong>${escapeHtml(student.name)}</strong><span>${escapeHtml(student.email)}</span></div><form class="assignment-form" data-form="assign-student" data-id="${student.id}"><label class="visually-hidden" for="teacher-${student.id}">Assigned teacher</label><select id="teacher-${student.id}" name="teacherId"><option value="">Unassigned</option>${adminData.teachers.map((teacher) => `<option value="${teacher.id}" ${teacher.id === student.teacherId ? "selected" : ""}>${escapeHtml(teacher.name)}</option>`).join("")}</select><button class="button small quiet" type="submit">Save assignment</button></form><div class="row-actions"><button class="text-button" data-action="reset-password" data-id="${student.id}">Change password</button><button class="text-button danger-text" data-action="remove-account" data-id="${student.id}" data-role="student">Remove</button></div></div>`).join("") : `<p class="muted">Create student accounts and assign a teacher.</p>`;
    shell(`<div class="dashboard-head"><div><span class="eyebrow">ADMINISTRATION</span><h1>School accounts</h1><p>Create accounts and manage teacher assignments.</p></div></div><div class="editor-columns">${accountForm("teacher")}${accountForm("student")}</div>${signInSheet()}${performance()}${teacherWork()}<section class="section-block panel form-panel"><div class="section-title"><h2>Teachers</h2></div>${teacherRows}</section><section class="section-block panel form-panel"><div class="section-title"><h2>Students</h2></div>${studentRows}</section><p class="notice">Share account emails and passwords with your school community using your approved channels.</p>`);
  }

  function aiGenerator() {
    return `<section class="panel form-panel ai-generator"><h2>✦ AI question generator</h2><p class="muted">Upload your lesson as a PDF or Word file and the AI writes 30 objective and 20 written questions. You check them before your students see them.</p><form data-form="new-exam"><div class="ai-fields"><label>Exam title<input name="title" placeholder="e.g. Plants test" required maxlength="160"></label><label>Subject<input name="subject" placeholder="e.g. Science" required maxlength="100"></label><label>Topic<input name="topic" placeholder="e.g. Parts of a plant" required maxlength="300"></label></div>${sourceFields}<button class="button primary" type="submit">Generate questions</button></form></section>`;
  }

  function teacher() {
    const cards = teacherData.exams.length ? `<div class="exam-grid admin-exam-grid">${teacherData.exams.map((exam) => `<article class="exam-card"><div class="exam-card-top"><span class="subject-chip">${escapeHtml(exam.subject)}</span><span class="status ${exam.status}">${exam.status === "published" ? "✓ Published" : "Draft"}</span></div><h3>${escapeHtml(exam.title)}</h3><p>${exam.questions.length} questions · ${escapeHtml(exam.topic)}</p><div class="card-actions">${exam.status === "draft" ? `<button class="button small primary" data-action="edit-exam" data-id="${exam.id}">Edit draft</button>` : `<button class="button small primary" data-action="scores" data-id="${exam.id}">View scores</button>`}<button class="button small quiet" data-action="preview" data-id="${exam.id}">Preview</button><button class="text-button" data-action="word" data-id="${exam.id}">Export Word</button><button class="text-button danger-text" data-action="delete-exam" data-id="${exam.id}">Delete</button></div></article>`).join("")}</div>` : `<div class="empty-state"><span>✦</span><h3>No exams yet</h3><p>Create an exam from a topic to automatically draft questions.</p></div>`;
    const students = teacherData.students.length ? teacherData.students.map((student) => `<div class="student-row"><div><strong>${escapeHtml(student.name)}</strong><span>${escapeHtml(student.email)}</span></div></div>`).join("") : `<p class="muted">The administrator has not assigned students to you yet.</p>`;
    const scores = teacherData.submissions.length ? teacherData.submissions.map((submission) => {
      const exam = teacherData.exams.find((item) => item.id === submission.examId);
      return exam ? `<div class="score-row"><button class="link-button" data-action="scores" data-id="${exam.id}"><strong>${escapeHtml(submission.student.name)}</strong>, ${escapeHtml(exam.title)}</button><span>${scoreLabel(submission, exam)}</span></div>` : "";
    }).join("") : `<p class="muted">No results from your assigned students yet.</p>`;
    shell(`<div class="dashboard-head"><div><span class="eyebrow">TEACHER SPACE</span><h1>Hello, ${escapeHtml(teacherData.user.name.split(" ")[0])}</h1><p>Only students assigned to you are shown here.</p></div><button class="button primary" data-action="new-exam">＋ New exam</button></div>${nextSteps()}${aiGenerator()}<div class="admin-dashboard-grid"><div class="admin-column"><section class="section-block dashboard-panel"><div class="section-title"><h2>My students</h2><span class="count-pill">${teacherData.students.length}</span></div>${students}</section></div><div class="admin-column"><section class="section-block"><div class="section-title"><h2>My exams</h2></div>${cards}</section></div><div class="admin-column"><section class="section-block dashboard-panel"><div class="section-title"><h2>My students’ scores</h2></div>${scores}</section></div></div>`);
  }

  const scoreBox = (label, part) => `<div class="score-box"><span>${label}</span><strong>${part.score} / ${part.total}</strong></div>`;
  const waitingNote = (result) => result.marking === "pending" ? "The AI is marking your paper. Your score will show here by itself." : "Your teacher will mark your paper. Your score will show here after that.";

  function studentScore(result) {
    if (!result.marked) return `<p class="muted">${waitingNote(result)}</p>`;
    return `${scoreBox("Total score", result)}<p class="muted">${result.reviewed ? "Reviewed by your teacher." : "Marked by AI. Your teacher will review it."}</p><button class="button small primary" data-action="result" data-id="${result.examId}">See my answers</button>`;
  }

  function renderResult() {
    const exam = examById(activeExamId);
    const result = studentData.submissions.find((item) => item.examId === activeExamId);
    if (!exam || !result) { screen = "student"; student(); return; }
    const heading = `<a class="back-link" href="#" data-action="dashboard">← My exams</a><div class="page-heading"><span class="eyebrow">${escapeHtml(exam.subject)} · RESULT</span><h1>${escapeHtml(exam.title)}</h1></div>`;
    if (!result.marked) { shell(`${heading}<p class="notice" role="status">${waitingNote(result)}</p>`); return; }
    const percent = result.total ? ` (${Math.round(result.score / result.total * 100)}%)` : "";
    const parts = result.hasWritten && result.objective.total ? `${scoreBox("Objective", result.objective)}${scoreBox("Written", result.written)}` : "";
    const feedback = result.reviewed
      ? `<div class="advice"><strong>Your teacher’s feedback</strong><p>${escapeHtml(result.comment || "Your teacher has reviewed your paper.")}</p></div>`
      : `<p class="muted">Marked by AI. Your teacher will review it and give you feedback.</p>`;
    const questions = result.questions.map((item, index) => {
      const [state, label] = item.marks === item.max ? ["right", "✓ Correct"] : item.marks ? ["part", "Partly correct"] : ["wrong", item.answer ? "✗ Wrong" : "✗ Not answered"];
      const correct = state !== "right" && item.correct ? `<p><b>${item.kind === "objective" ? "Correct answer" : "A good answer"}:</b> ${escapeHtml(item.correct)}</p>` : "";
      return `<article class="submission-card answer-result ${state}"><div class="score-heading"><strong>${index + 1}. ${escapeHtml(item.prompt)}</strong><span class="verdict">${label} · ${item.marks}/${item.max}</span></div><p class="pupil-answer"><b>Your answer:</b> ${escapeHtml(item.answer || "No answer")}</p>${correct}${item.feedback ? `<p><b>Feedback:</b> ${escapeHtml(item.feedback)}</p>` : ""}</article>`;
    }).join("");
    shell(`${heading}<section class="panel form-panel result-summary">${scoreBox(`Total score${percent}`, result)}${parts}${feedback}</section>${questions}`);
  }

  function student() {
    const cards = studentData.exams.length ? `<div class="exam-grid">${studentData.exams.map((exam) => {
      const submission = studentData.submissions.find((item) => item.examId === exam.id);
      return `<article class="exam-card student-card"><div class="exam-card-top"><span class="subject-chip">${escapeHtml(exam.subject)}</span><span class="question-type">${exam.questions.length} questions</span></div><h3>${escapeHtml(exam.title)}</h3>${exam.instructions ? `<p>${escapeHtml(exam.instructions)}</p>` : ""}${submission ? `<span class="status submitted">Submitted</span>${studentScore(submission)}` : `<button class="button primary" data-action="take-exam" data-id="${exam.id}">Start exam →</button>`}</article>`;
    }).join("")}</div>` : `<div class="empty-state"><span>✦</span><h3>Nothing to take yet</h3><p>Your teacher’s published exams will show up here.</p></div>`;
    shell(`<div class="dashboard-head"><div><span class="eyebrow">STUDENT SPACE</span><h1>Hello, ${escapeHtml(studentData.user.name.split(" ")[0])}!</h1><p>Choose an exam and give it your best.</p></div><div class="welcome-badge">✦ <span>You’ve got this!</span></div></div><section class="section-block"><div class="section-title"><h2>Your exams</h2></div>${cards}</section>`);
  }

  function questionEditor(question, index) {
    return `<details class="question-admin"><summary><span class="q-number">${index + 1}</span><span>${escapeHtml(question.prompt)}</span><span class="question-type">${question.kind} · ${question.marks} mark${question.marks === 1 ? "" : "s"}</span></summary><form class="question-form" data-form="edit-question" data-id="${question.id}"><label>Question<textarea name="prompt" rows="2" required>${escapeHtml(question.prompt)}</textarea></label><div class="two-col"><label>Type<select name="kind"><option value="objective" ${question.kind === "objective" ? "selected" : ""}>Objective</option><option value="written" ${question.kind === "written" ? "selected" : ""}>Written</option></select></label><label>Marks<input name="marks" type="number" min="1" max="1000" value="${question.marks}" required></label></div><label class="model-answer" ${question.kind === "written" ? "" : "hidden"}>Model answer (the AI marks against this)<textarea name="answer" rows="3" maxlength="2000">${escapeHtml(question.answer || "")}</textarea></label><div class="options-edit" ${question.kind === "written" ? "hidden" : ""}>${letters.map((letter) => `<label>Option ${letter}<input name="option_${letter}" value="${escapeHtml(question.options?.[letter] || "")}" ${question.kind === "objective" ? "required" : "disabled"}></label>`).join("")}<label>Correct answer<select name="correct" ${question.kind === "objective" ? "required" : "disabled"}>${letters.map((letter) => `<option value="${letter}" ${question.correct === letter ? "selected" : ""}>${letter}</option>`).join("")}</select></label></div><div class="row-actions"><button class="button small primary" type="submit">Save question</button><button class="text-button danger-text" type="button" data-action="delete-question" data-id="${question.id}">Delete question</button></div></form></details>`;
  }

  function renderEditor() {
    const exam = examById(activeExamId);
    if (!exam) { screen = "teacher"; render(); return; }
    const heading = `<a class="back-link" href="#" data-action="dashboard">← Teacher dashboard</a><div class="page-heading"><span class="eyebrow">${exam.status.toUpperCase()} EXAM</span><h1>${escapeHtml(exam.title)}</h1><p>${escapeHtml(exam.subject)} · ${escapeHtml(exam.topic)}</p></div>`;
    if (exam.status !== "draft") {
      shell(`${heading}<p class="notice">Published exams are read-only to preserve student attempts and scores.</p><button class="button quiet" data-action="preview" data-id="${exam.id}">Preview student view</button><button class="button quiet" data-action="word" data-id="${exam.id}">Export Word exam and marking scheme</button>`);
      return;
    }
    const formFields = `<label>Question<textarea name="prompt" rows="3" required></textarea></label><div class="two-col"><label>Type<select name="kind"><option value="objective">Objective</option><option value="written">Written</option></select></label><label>Marks<input name="marks" type="number" min="1" max="1000" value="1" required></label></div><label class="model-answer" hidden>Model answer (the AI marks against this)<textarea name="answer" rows="3" maxlength="2000"></textarea></label><div class="options-add">${letters.map((letter) => `<label>Option ${letter}<input name="option_${letter}" required></label>`).join("")}<label>Correct answer<select name="correct" required><option value="">Choose one</option>${letters.map((letter) => `<option value="${letter}">${letter}</option>`).join("")}</select></label></div>`;
    shell(`${heading}<form class="panel compact-form" data-form="exam-details"><h2>Exam details</h2><div class="two-col"><label>Title<input name="title" value="${escapeHtml(exam.title)}" maxlength="160" required></label><label>Subject<input name="subject" value="${escapeHtml(exam.subject)}" maxlength="100" required></label></div><div class="two-col"><label>Topic<input name="topic" value="${escapeHtml(exam.topic)}" required></label><label>Instructions<input name="instructions" value="${escapeHtml(exam.instructions)}"></label></div><button class="button small quiet" type="submit">Save details</button></form><section class="section-block"><div class="section-title"><h2>Questions <span class="count-pill">${exam.questions.length}</span></h2></div><div class="question-list">${exam.questions.map(questionEditor).join("") || `<p class="muted">AI questions will appear here. Review and correct them before publishing.</p>`}</div></section><div class="editor-columns"><section class="panel form-panel"><h2>Add a question</h2><form data-form="add-question">${formFields}<button class="button primary" type="submit">Add question</button></form><h2 class="ai-heading">Generate new questions</h2><form data-form="ai-draft"><label>Topic<input name="topic" value="${escapeHtml(exam.topic)}" required></label>${sourceFields}<button class="button quiet" type="submit">Add new questions</button>${exam.questions.length ? ` <button class="button quiet" type="submit" value="replace">Replace with new questions</button>` : ""}</form><p class="form-note">AI drafts include suggested answers. Check every question and correct answer before publishing.</p></section><section class="panel form-panel"><h2>My question bank</h2><p class="muted">Reuse a question from one of your published exams.</p>${bank.map((question) => `<div class="bank-row"><p>${escapeHtml(question.prompt)}<small>${escapeHtml(question.sourceTitle)}</small></p><button class="button small quiet" data-action="copy-question" data-id="${question.id}">Copy</button></div>`).join("") || `<p class="muted">Publish an exam first to build your question bank.</p>`}</section></div><div class="publish-bar"><div><strong>Ready for your students?</strong><small>Check every AI suggestion before publishing.</small></div><button class="button quiet" data-action="preview" data-id="${exam.id}">Preview student view</button><button class="button primary" data-action="publish" data-id="${exam.id}">Approve & publish</button></div>`);
  }

  function renderNewExam() {
    shell(`<a class="back-link" href="#" data-action="dashboard">← Teacher dashboard</a><div class="page-heading"><span class="eyebrow">NEW EXAM</span><h1>Create an exam.</h1><p>Give a topic, type your questions or notes, or upload a file. Questions are generated for you to review.</p></div><form class="panel form-panel" data-form="new-exam"><label>Exam title<input name="title" placeholder="e.g. Our Environment — Term 2" required maxlength="160"></label><div class="two-col"><label>Subject<input name="subject" placeholder="e.g. Science" required maxlength="100"></label><label>Topic<input name="topic" placeholder="e.g. Plants and animals" required maxlength="300"></label></div><label>Instructions <span class="optional">(optional)</span><textarea name="instructions" rows="3"></textarea></label>${sourceFields}<button class="button primary" type="submit">Create draft & generate questions →</button><p class="form-note">Generated questions and answer keys are drafts. Review for accuracy before publishing.</p></form>`);
  }

  function renderTake(preview = false) {
    const exam = examById(activeExamId);
    if (!exam) { screen = user.role === "teacher" ? "teacher" : "student"; render(); return; }
    const card = (question, index) => `<fieldset class="panel question-card"><legend><span class="q-number">${index + 1}</span><span class="q-marks">${question.marks} mark${question.marks === 1 ? "" : "s"}</span></legend><h2>${escapeHtml(question.prompt)}</h2>${question.kind === "objective" ? `<p class="answer-hint">Tick one box</p><div class="option-list">${letters.map((letter) => `<label class="option"><input type="radio" name="answer_${question.id}" value="${letter}" ${preview ? "disabled" : ""} required><span class="option-letter">${letter}</span><span>${escapeHtml(question.options[letter])}</span></label>`).join("")}</div>` : `<label class="written-answer"><span class="answer-hint">Write your answer in the box below</span><textarea name="answer_${question.id}" rows="5" placeholder="Type your answer here…" ${preview ? "disabled" : ""}></textarea></label>`}</fieldset>`;
    // Tick-box questions first, then the ones to write, numbered straight through.
    let number = 0;
    const questions = [["objective", "Tick the correct answer"], ["written", "Write your answers"]]
      .map(([kind, title]) => [title, exam.questions.filter((question) => question.kind === kind)])
      .filter(([, list]) => list.length)
      .map(([title, list], index) => `<h2 class="exam-section">Section ${"AB"[index]}: ${title}</h2>${list.map((question) => card(question, number++)).join("")}`).join("");
    shell(`<a class="back-link" href="#" data-action="${preview ? "dashboard" : "student-dashboard"}">← ${preview ? "Teacher dashboard" : "My exams"}</a><div class="page-heading"><span class="eyebrow">${escapeHtml(exam.subject)}${preview ? " · PREVIEW" : ""}</span><h1>${escapeHtml(exam.title)}</h1>${exam.instructions ? `<p>${escapeHtml(exam.instructions)}</p>` : ""}</div>${preview ? "" : `<p class="notice">Stay on this page until you submit. If you switch to another tab or app, you will be signed out. Your answers are kept on this device for when you sign in again.</p>`}${preview ? `${questions}<p class="notice">This is a preview. Answers are not saved.</p>` : `<form class="exam-form" data-form="take-exam">${questions}<button class="button primary submit-exam" type="submit">Submit exam</button></form>`}`);
  }

  function reviewCard(submission, exam) {
    const state = paperState(submission, exam);
    const written = exam.questions.filter((question) => question.kind === "written");
    const objective = exam.questions.filter((question) => question.kind === "objective");
    const answers = written.map((question, index) => {
      const mark = submission.written?.[question.id];
      return `<fieldset class="review-answer"><legend>Written ${index + 1}</legend><strong>${escapeHtml(question.prompt)}</strong><p class="pupil-answer">${escapeHtml(submission.answers[question.id] || "No answer provided.")}</p>${question.answer ? `<p class="muted">Model answer: ${escapeHtml(question.answer)}</p>` : ""}<div class="review-fields"><label>Mark (out of ${question.marks})<input name="mark_${question.id}" type="number" min="0" max="${question.marks}" step="1" value="${mark ? mark.marks : ""}" required></label><label>Feedback to pupil<input name="feedback_${question.id}" maxlength="1000" value="${escapeHtml(mark?.feedback || "")}"></label></div></fieldset>`;
    }).join("");
    const sendButton = `<button class="button primary" type="submit">${submission.reviewedAt ? "Save changes" : "Send feedback to pupil"}</button>`;
    const comment = `<label class="review-comment">Your feedback to the pupil <span class="optional">(optional)</span><input name="comment" maxlength="1000" value="${escapeHtml(submission.comment || "")}"></label>`;
    const review = !written.length
      ? `<form data-form="review" data-id="${submission.id}">${comment}<div class="row-actions">${sendButton}</div></form>`
      : state === "marking" ? `<p class="notice">The AI is marking this paper.</p>` : `${state === "unmarked" ? `<p class="notice">The AI has not marked this paper. Ask it to, or type the marks yourself.</p>` : ""}${submission.advice ? `<div class="advice"><strong>What to do next with ${escapeHtml(submission.student.name.split(" ")[0])}</strong><p>${escapeHtml(submission.advice)}</p></div>` : ""}<details ${submission.reviewedAt ? "" : "open"}><summary>Written answers, marks and feedback</summary><form data-form="review" data-id="${submission.id}">${answers}${comment}<div class="row-actions">${sendButton}${submission.reviewedAt ? "" : `<button class="button quiet" type="button" data-action="ai-mark" data-id="${submission.id}">Mark again with AI</button>`}</div></form></details>`;
    const choices = objective.length ? `<details><summary>Objective answers (marked automatically)</summary><div class="response-list">${objective.map((question) => {
      const given = submission.answers[question.id];
      return `<div><strong>${escapeHtml(question.prompt)}</strong><p>${given === question.correct ? "✓ Correct" : "✗ Wrong"} · Answered ${escapeHtml(given || "nothing")} · Correct answer ${question.correct}</p></div>`;
    }).join("")}</div></details>` : "";
    return `<article class="submission-card"><div class="score-heading"><div><strong>${escapeHtml(submission.student.name)}</strong><small>${escapeHtml(submission.student.email)}</small></div><span class="score-pill">${scoreLabel(submission, exam)}</span><time>${new Date(submission.submittedAt).toLocaleString()}</time></div>${choices}${review}</article>`;
  }

  function renderScores() {
    const exam = scoreData.exam;
    const results = scoreData.submissions.map((submission) => {
      const parts = partScores(submission, exam);
      return [escapeHtml(submission.student.name), parts.objective, parts.written, scoreLabel(submission, exam), submission.reviewedAt ? "Feedback sent" : paperState(submission, exam) === "marking" ? "Marking" : "To review"];
    });
    const rows = scoreData.submissions.length ? `${tableSection("Results", table(["Student", "Objective", "Written", "Total", "Status"], results, ""))}${scoreData.submissions.map((submission) => reviewCard(submission, exam)).join("")}` : `<div class="empty-state"><span>✓</span><h3>No submissions yet</h3><p>Scores will appear when your students finish this exam.</p></div>`;
    shell(`<a class="back-link" href="#" data-action="dashboard">← Teacher dashboard</a><div class="dashboard-head"><div><span class="eyebrow">RESULTS</span><h1>${escapeHtml(exam.title)}</h1><p>Students see their result as soon as the AI has marked it. Check the marks, change any you disagree with, and send your feedback.</p></div></div>${rows}`);
  }

  // Keeps checking while the AI marks, without wiping anything the teacher has typed.
  let poll = null;
  function watchMarking() {
    clearTimeout(poll);
    if (user?.role === "student") return watchResult();
    if (user?.role !== "teacher") return;
    const waiting = screen === "scores" ? scoreData.submissions.some((item) => item.marking === "pending")
      : screen === "teacher" && teacherData.submissions.some((item) => item.marking === "pending");
    if (!waiting) return;
    const watched = screen;
    poll = setTimeout(async () => {
      try {
        if (watched === "scores") {
          const fresh = await api(`/api/teacher/exams/${scoreData.exam.id}/scores`);
          const finished = scoreData.submissions.some((item) => item.marking === "pending" && fresh.submissions.find((next) => next.id === item.id)?.marking !== "pending");
          if (screen !== watched) return;
          if (finished && !document.activeElement?.matches("input, textarea")) { scoreData = fresh; await render(); return; }
        } else {
          await refresh();
          // Don't redraw over something the teacher is filling in.
          const form = app.querySelector(".ai-generator form");
          const typing = form && (form.contains(document.activeElement) || [...form.querySelectorAll("input, textarea")].some((field) => field.value));
          if (screen === watched && !typing) { await render(); return; }
        }
      } catch {}
      watchMarking();
    }, 4000);
  }

  function watchResult() {
    if (!["student", "result"].includes(screen) || !studentData.submissions.some((item) => !item.marked)) return;
    const watched = screen;
    poll = setTimeout(async () => {
      try {
        const fresh = await api("/api/student/dashboard");
        if (screen !== watched) return;
        const changed = JSON.stringify(fresh) !== JSON.stringify(studentData);
        studentData = fresh;
        if (changed) { await render(); return; }
      } catch {}
      watchMarking();
    }, 4000);
  }

  function examForm(exam) {
    const questions = exam.questions.map((question, index) => `<article><h3>${index + 1}. ${escapeHtml(question.prompt)} (${question.marks} marks)</h3>${question.kind === "objective" ? `<ol type="A">${letters.map((letter) => `<li>${escapeHtml(question.options[letter])}</li>`).join("")}</ol>` : `<p>Written response: ______________________________________</p>`}</article>`).join("");
    return `<h1>${escapeHtml(exam.title)}</h1><p>${escapeHtml(exam.subject)} · ${escapeHtml(exam.topic)}</p>${exam.instructions ? `<p>${escapeHtml(exam.instructions)}</p>` : ""}${questions}`;
  }

  function download(name, content, type) {
    const link = document.createElement("a");
    const href = URL.createObjectURL(new Blob([content], { type }));
    link.href = href;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }

  function exportWord(exam) {
    const scheme = `<h1>Marking scheme</h1>${exam.questions.map((question, index) => `<p>${index + 1}. ${escapeHtml(question.kind === "objective" ? question.correct : question.answer || "Written answer — teacher review")} (${question.marks} marks)</p>`).join("")}`;
    const doc = (content) => `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(exam.title)}</title></head><body>${content}</body></html>`;
    const name = exam.title.replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
    download(`${name}-exam-and-marking-scheme.doc`, doc(`${examForm(exam)}${scheme}`), "application/msword;charset=utf-8");
  }

  async function render() {
    try {
      if (user && screen === "messages") { renderMessages(); return; }
      if (user?.role === "admin") {
        if (!adminData) await refresh();
        if (screen === "admin-teacher") adminTeacherPage();
        else if (screen === "admin-student") adminStudentPage();
        else admin();
        return;
      }
      if (user?.role === "teacher") {
        if (!teacherData) await refresh();
        if (screen === "editor") renderEditor();
        else if (screen === "new-exam") renderNewExam();
        else if (screen === "scores") renderScores();
        else if (screen === "preview") renderTake(true);
        else teacher();
        watchMarking();
        return;
      }
      if (user?.role === "student") {
        if (!studentData) await refresh();
        if (screen === "take") renderTake();
        else if (screen === "result") renderResult();
        else student();
        watchMarking();
        return;
      }
      if (["student-login", "teacher-login", "admin-login"].includes(screen)) auth(screen);
      else home();
    } catch (error) {
      errorMessage = error.message;
      if (error.message.includes("sign in") || error.message.includes("permission")) {
        user = null;
        adminData = null;
        teacherData = null;
        studentData = null;
        screen = "home";
      }
      home();
    }
  }

  // A student who switches tabs or apps during an exam is signed out.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden || user?.role !== "student" || screen !== "take") return;
    // keepalive lets the sign out finish while the page is in the background.
    api("/api/logout", { method: "POST", body: {}, keepalive: true }).catch(() => {});
    user = null; studentData = null; screen = "student-login"; resetChat();
    errorMessage = "You were signed out because you left the exam page. Sign in again to continue.";
    render();
  });

  app.addEventListener("change", (event) => {
    if (event.target.name !== "kind") return;
    const form = event.target.closest("form");
    const written = event.target.value === "written";
    form.querySelector(".model-answer").hidden = !written;
    form.querySelector(".options-edit, .options-add").hidden = written;
    form.querySelectorAll(".options-edit input, .options-edit select, .options-add input, .options-add select").forEach((field) => {
      field.disabled = written;
      field.required = !written;
    });
  });

  app.addEventListener("click", async (event) => {
    if (answering() && event.target.closest("[data-screen], [data-action]")) {
      event.preventDefault();
      if (!window.confirm("Leave the exam? Your answers are kept on this device until you submit.")) return;
    }
    const screenLink = event.target.closest("[data-screen]");
    if (screenLink) {
      event.preventDefault();
      screen = screenLink.dataset.screen;
      return render();
    }
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const action = button.dataset.action;
    const targetId = button.dataset.id;
    const exam = examById(targetId);
    const key = `${action}:${targetId}`;
    event.preventDefault();
    if (busy.has(key)) return;
    busy.add(key);
    try {
      if (action === "dashboard") { screen = user.role; await refresh(); }
      else if (action === "messages" || action === "open-chat") {
        screen = "messages";
        chat = { ...chat, activeId: action === "open-chat" ? targetId : "", thread: null };
        await loadChat();
      }
      else if (action === "student-dashboard") screen = "student";
      else if (action === "view-teacher" || action === "view-student") {
        await refresh();
        viewedId = targetId;
        screen = action === "view-teacher" ? "admin-teacher" : "admin-student";
      }
      else if (action === "logout") {
        await api("/api/logout", { method: "POST", body: {} });
        user = null; adminData = null; teacherData = null; studentData = null; screen = "home"; resetChat();
      } else if (action === "new-exam") screen = "new-exam";
      else if (action === "edit-exam") {
        activeExamId = targetId;
        bank = (await api("/api/teacher/question-bank")).questions;
        screen = "editor";
      } else if (action === "scores") {
        scoreData = await api(`/api/teacher/exams/${targetId}/scores`);
        screen = "scores";
      } else if (action === "preview") { activeExamId = targetId; screen = "preview"; }
      else if (action === "ai-mark") {
        clearDraft(`draft:${user.id}:review:${targetId}`);
        await api(`/api/teacher/submissions/${targetId}/mark`, { method: "POST", body: {} });
        scoreData = await api(`/api/teacher/exams/${scoreData.exam.id}/scores`);
      }
      else if (action === "take-exam") { activeExamId = targetId; screen = "take"; }
      else if (action === "result") { await refresh(); activeExamId = targetId; screen = "result"; window.scrollTo(0, 0); }
      else if (action === "reset-password") {
        const password = window.prompt("New password (at least 8 characters). Leave blank to generate one.");
        if (password === null) return;
        const result = await api(`/api/admin/users/${targetId}/reset-password`, { method: "POST", body: { password } });
        message = `${result.message} Password: ${result.temporaryPassword}`;
        await refresh();
      } else if (action === "remove-account" && window.confirm(button.dataset.role === "teacher" ? "Remove this teacher account? Their exams and all students' results for those exams will be deleted for good." : `Remove this ${button.dataset.role} account and its results? This cannot be undone.`)) {
        const result = await api(`/api/admin/users/${targetId}`, { method: "DELETE", body: { confirm: true } });
        message = result.message;
        await refresh();
      } else if (action === "publish" && window.confirm("Publish this exam? Only your assigned students will be able to take it.")) {
        const result = await api(`/api/teacher/exams/${targetId}/publish`, { method: "POST", body: {} });
        message = `✓ Published. “${exam?.title}” is now open to your students.`;
        await refresh();
        screen = "teacher";
        window.scrollTo(0, 0);
      } else if (action === "delete-exam" && window.confirm(`Delete "${exam?.title}" and all submissions?`)) {
        const result = await api(`/api/teacher/exams/${targetId}`, { method: "DELETE" });
        message = result.message;
        await refresh();
      } else if (action === "delete-question" && window.confirm("Delete this question?")) {
        await api(`/api/teacher/exams/${activeExamId}/questions/${targetId}`, { method: "DELETE" });
        message = "Question deleted.";
        await refresh();
      } else if (action === "copy-question") {
        await api(`/api/teacher/exams/${activeExamId}/questions`, { method: "POST", body: { copyId: targetId } });
        message = "Question copied to this draft.";
        await refresh();
      } else if (action === "word") exportWord(exam);
      await render();
    } catch (error) {
      await fail(error);
    } finally {
      busy.delete(key);
    }
  });

  app.addEventListener("submit", async (event) => {
    const form = event.target.closest("form[data-form]");
    if (!form) return;
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form).entries());
    const type = form.dataset.form;
    const key = type === "new-exam" || type === "ai-draft" ? "generate" : `${type}:${form.dataset.id || form.dataset.role || ""}`;
    if (busy.has(key)) return flash("Still working. Please wait.", "success");
    if (type === "take-exam") {
      const blank = [...form.querySelectorAll("textarea")].filter((field) => !field.value.trim()).length;
      if (blank && !window.confirm(`You have not answered ${blank} written question${blank === 1 ? "" : "s"}. Submit anyway?`)) return;
    }
    busy.add(key);
    const buttons = form.querySelectorAll('button[type="submit"]');
    buttons.forEach((button) => { button.disabled = true; });
    let unsentText = "";
    const savedDraft = user && type !== "auth" ? draftKey(form) : "";
    try {
      switch (form.dataset.form) {
        case "auth": {
          const mode = form.dataset.mode;
          const role = mode === "admin-login" ? "admin" : mode === "teacher-login" ? "teacher" : "student";
          const result = await api("/api/login", { method: "POST", body: { ...values, role } });
          user = result.user;
          screen = user.role;
          adminData = null; teacherData = null; studentData = null;
          resetChat();
          await loadChat().catch(() => {});
          break;
        }
        case "message": {
          const field = form.elements.text;
          const sent = field.value;
          const target = form.dataset.id;
          const result = await api(`/api/messages/${target}`, { method: "POST", body: { text: sent } });
          // Anything typed while this was on its way stays in the box.
          if (field.value === sent) { field.value = ""; clearDraft(savedDraft); }
          if (chat.thread?.contact.id === target && !chat.thread.messages.some((item) => item.id === result.message.id)) {
            chat.thread.messages.push(result.message);
            paintChat();
            scrollChat();
          }
          return;
        }
        case "create-account": {
          const role = form.dataset.role;
          const result = await api(`/api/admin/${role === "teacher" ? "teachers" : "students"}`, { method: "POST", body: values });
          message = `${result.message} Email: ${result.user.email}. Password: ${result.temporaryPassword}`;
          await refresh();
          break;
        }
        case "assign-student": {
          const result = await api(`/api/admin/students/${form.dataset.id}/assignment`, { method: "PATCH", body: values });
          message = result.message;
          await refresh();
          break;
        }
        case "new-exam": {
          const { text, file, ...details } = values;
          const result = await api("/api/teacher/exams", { method: "POST", body: details });
          const examId = result.exam.id;
          activeExamId = examId;
          await refresh();
          bank = (await api("/api/teacher/question-bank")).questions;
          screen = "editor";
          try {
            const generated = await draftRequest(values, examId, (text) => { message = text; return render(); });
            for (const question of generated.questions) await api(`/api/teacher/exams/${examId}/questions`, { method: "POST", body: question });
            message = `${summarise(generated.questions)} drafted. Next: check each question and answer, then press Approve & publish.`;
          } catch (error) {
            unsentText = values.text;
            errorMessage = `The exam draft was saved, but questions could not be generated automatically: ${error.message}`;
          }
          await refresh();
          bank = (await api("/api/teacher/question-bank")).questions;
          break;
        }
        case "exam-details":
          await api(`/api/teacher/exams/${activeExamId}`, { method: "PATCH", body: values });
          message = "Exam details saved.";
          await refresh();
          bank = (await api("/api/teacher/question-bank")).questions;
          break;
        case "add-question":
        case "edit-question": {
          const question = { prompt: values.prompt, kind: values.kind, marks: Number(values.marks) };
          if (values.kind === "objective") {
            question.options = Object.fromEntries(letters.map((letter) => [letter, values[`option_${letter}`]]));
            question.correct = values.correct;
          } else question.answer = values.answer;
          const isEdit = form.dataset.form === "edit-question";
          await api(`/api/teacher/exams/${activeExamId}/questions${isEdit ? `/${form.dataset.id}` : ""}`, { method: isEdit ? "PATCH" : "POST", body: question });
          message = isEdit ? "Question saved." : "Question added.";
          await refresh();
          break;
        }
        case "ai-draft": {
          const replace = event.submitter?.value === "replace";
          if (replace && !window.confirm("Replace all the questions in this draft with new ones?")) return;
          const examId = activeExamId;
          const old = replace ? examById(examId).questions : [];
          const result = await draftRequest(values, examId, (text) => flash(text, "success"));
          for (const question of result.questions) await api(`/api/teacher/exams/${examId}/questions`, { method: "POST", body: question });
          // Old questions go only once the new ones are saved, so a failure loses nothing.
          for (const question of old) await api(`/api/teacher/exams/${examId}/questions/${question.id}`, { method: "DELETE" });
          message = `${summarise(result.questions)} ${replace ? "replaced the old ones" : "added"}. Review them before publishing.`;
          await refresh();
          break;
        }
        case "review": {
          const marks = {};
          const feedback = {};
          for (const [key, value] of Object.entries(values)) {
            if (key.startsWith("mark_")) marks[key.slice(5)] = value;
            if (key.startsWith("feedback_")) feedback[key.slice(9)] = value;
          }
          const result = await api(`/api/teacher/submissions/${form.dataset.id}/review`, { method: "POST", body: { marks, feedback, comment: values.comment } });
          message = result.message;
          scoreData = await api(`/api/teacher/exams/${scoreData.exam.id}/scores`);
          await refresh();
          break;
        }
        case "take-exam": {
          const answers = {};
          new FormData(form).forEach((value, key) => { answers[key.slice(7)] = String(value).trim(); });
          const result = await api(`/api/student/exams/${activeExamId}/submit`, { method: "POST", body: { answers } });
          message = result.message;
          await refresh();
          screen = "result";
          window.scrollTo(0, 0);
          break;
        }
        default: return;
      }
      clearDraft(savedDraft);
      await render();
      const notes = app.querySelector('[data-form="ai-draft"] textarea[name="text"]');
      if (unsentText && notes) { notes.value = unsentText; saveDraft(notes.form); }
    } catch (error) {
      // The first answer can arrive even when the phone never hears back.
      if (type === "take-exam" && error.status === 409) {
        try {
          clearDraft(savedDraft);
          await refresh();
          message = "This exam has already been submitted.";
          screen = "student";
          await render();
        } catch (next) { await fail(next); }
      } else await fail(error);
    } finally {
      busy.delete(key);
      buttons.forEach((button) => { button.disabled = false; });
    }
  });

  (async () => {
    try {
      const result = await api("/api/session");
      user = result.user;
      if (user) {
        screen = user.role;
        await refresh();
        await loadChat().catch(() => {});
      }
      await render();
    } catch (error) {
      errorMessage = error.message;
      home();
    }
  })();
})();
