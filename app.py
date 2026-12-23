import csv
import io
import json
import os
import secrets
import smtplib
import sqlite3
import urllib.error
import urllib.request
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from functools import wraps
from pathlib import Path

from docx import Document
from flask import (
    Flask,
    abort,
    flash,
    make_response,
    redirect,
    render_template,
    request,
    session,
    url_for,
)
from werkzeug.security import check_password_hash, generate_password_hash


BASE_DIR = Path(__file__).resolve().parent
DATABASE = os.environ.get("DATABASE_PATH", str(BASE_DIR / "exammate.sqlite3"))
app = Flask(__name__)
app.config.update(
    SECRET_KEY=os.environ.get("SECRET_KEY") or secrets.token_hex(32),
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE", "").lower() == "true",
    MAX_CONTENT_LENGTH=2 * 1024 * 1024,
)


@contextmanager
def db():
    connection = sqlite3.connect(DATABASE)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def utcnow():
    return datetime.now(timezone.utc)


def init_db():
    with db() as con:
        con.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('admin', 'student')),
                approved INTEGER NOT NULL DEFAULT 0,
                failed_attempts INTEGER NOT NULL DEFAULT 0,
                locked_until TEXT,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS exams (
                id INTEGER PRIMARY KEY,
                title TEXT NOT NULL,
                subject TEXT NOT NULL,
                topic TEXT NOT NULL DEFAULT '',
                instructions TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL CHECK(status IN ('draft', 'published')),
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS questions (
                id INTEGER PRIMARY KEY,
                exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
                kind TEXT NOT NULL CHECK(kind IN ('objective', 'written')),
                prompt TEXT NOT NULL,
                option_a TEXT,
                option_b TEXT,
                option_c TEXT,
                option_d TEXT,
                correct_answer TEXT,
                marks INTEGER NOT NULL DEFAULT 1 CHECK(marks > 0),
                position INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS submissions (
                id INTEGER PRIMARY KEY,
                student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
                objective_score INTEGER NOT NULL DEFAULT 0,
                total_objective_marks INTEGER NOT NULL DEFAULT 0,
                submitted_at TEXT NOT NULL,
                UNIQUE(student_id, exam_id)
            );
            CREATE TABLE IF NOT EXISTS answers (
                id INTEGER PRIMARY KEY,
                submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
                question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
                answer TEXT NOT NULL DEFAULT '',
                UNIQUE(submission_id, question_id)
            );
            """
        )
        admin_email = os.environ.get("ADMIN_EMAIL", "").strip().lower()
        admin_password = os.environ.get("ADMIN_PASSWORD", "")
        admin_name = os.environ.get("ADMIN_NAME", "ExamMate Administrator").strip()
        if bool(admin_email) != bool(admin_password):
            raise RuntimeError("Set both ADMIN_EMAIL and ADMIN_PASSWORD to bootstrap the admin account.")
        if admin_email:
            if len(admin_password) < 8:
                raise RuntimeError("ADMIN_PASSWORD must be at least 8 characters.")
            con.execute(
                """INSERT OR IGNORE INTO users
                   (name, email, password_hash, role, approved, created_at)
                   VALUES (?, ?, ?, 'admin', 1, ?)""",
                (admin_name or "ExamMate Administrator", admin_email,
                 generate_password_hash(admin_password), utcnow().isoformat()),
            )


def csrf_token():
    token = session.get("_csrf_token")
    if not token:
        token = secrets.token_urlsafe(32)
        session["_csrf_token"] = token
    return token


app.jinja_env.globals["csrf_token"] = csrf_token


@app.before_request
def enforce_csrf():
    if request.method == "POST":
        supplied = request.form.get("_csrf_token", "")
        expected = session.get("_csrf_token", "")
        if not supplied or not expected or not secrets.compare_digest(supplied, expected):
            abort(400, "The form expired or could not be verified. Please reload and try again.")


def current_user():
    user_id = session.get("user_id")
    if not user_id:
        return None
    with db() as con:
        return con.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()


app.jinja_env.globals["current_user"] = current_user


def login_required(role=None):
    def decorator(view):
        @wraps(view)
        def wrapped(*args, **kwargs):
            user = current_user()
            if not user:
                return redirect(url_for("admin_login" if role == "admin" else "login"))
            if role and user["role"] != role:
                abort(403)
            if user["role"] == "student" and not user["approved"]:
                session.clear()
                flash("Your account is awaiting teacher approval.", "info")
                return redirect(url_for("login"))
            return view(*args, **kwargs)
        return wrapped
    return decorator


def send_email(recipient, subject, body):
    host = os.environ.get("SMTP_HOST")
    username = os.environ.get("SMTP_USERNAME")
    password = os.environ.get("SMTP_PASSWORD")
    sender = os.environ.get("SMTP_FROM") or username
    if not all((host, username, password, sender)):
        raise RuntimeError("SMTP is not configured. Set SMTP_HOST, SMTP_USERNAME, SMTP_PASSWORD, and SMTP_FROM.")
    from email.message import EmailMessage

    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = sender
    message["To"] = recipient
    message.set_content(body)
    port = int(os.environ.get("SMTP_PORT", "587"))
    with smtplib.SMTP(host, port, timeout=15) as client:
        client.starttls()
        client.login(username, password)
        client.send_message(message)


def admin_only():
    user = current_user()
    if not user or user["role"] != "admin":
        abort(403)
    return user


def get_exam(exam_id):
    with db() as con:
        exam = con.execute("SELECT * FROM exams WHERE id = ?", (exam_id,)).fetchone()
    if not exam:
        abort(404)
    return exam


def get_question(question_id):
    with db() as con:
        question = con.execute("SELECT * FROM questions WHERE id = ?", (question_id,)).fetchone()
    if not question:
        abort(404)
    return question


def question_payload(form):
    kind = form.get("kind", "objective")
    prompt = form.get("prompt", "").strip()
    marks_text = form.get("marks", "1")
    if kind not in ("objective", "written") or not prompt:
        raise ValueError("Choose a question type and enter the question text.")
    try:
        marks = int(marks_text)
    except ValueError as exc:
        raise ValueError("Marks must be a whole number greater than zero.") from exc
    if marks < 1 or marks > 1000:
        raise ValueError("Marks must be between 1 and 1000.")
    if kind == "objective":
        options = [form.get(f"option_{letter}", "").strip() for letter in "abcd"]
        correct = form.get("correct_answer", "").upper()
        if not all(options) or correct not in "ABCD":
            raise ValueError("Objective questions need four options and one correct answer.")
        return (kind, prompt, *options, correct, marks)
    return (kind, prompt, None, None, None, None, None, marks)


def save_question(exam_id, payload, question_id=None):
    with db() as con:
        if question_id:
            con.execute(
                """UPDATE questions SET kind=?, prompt=?, option_a=?, option_b=?, option_c=?,
                   option_d=?, correct_answer=?, marks=? WHERE id=? AND exam_id=?""",
                (*payload, question_id, exam_id),
            )
        else:
            position = con.execute(
                "SELECT COALESCE(MAX(position), 0) + 1 FROM questions WHERE exam_id=?",
                (exam_id,),
            ).fetchone()[0]
            con.execute(
                """INSERT INTO questions
                   (kind,prompt,option_a,option_b,option_c,option_d,correct_answer,marks,exam_id,position)
                   VALUES (?,?,?,?,?,?,?,?,?,?)""",
                (*payload, exam_id, position),
            )


@app.route("/")
def home():
    user = current_user()
    if user:
        return redirect(url_for("admin_dashboard" if user["role"] == "admin" else "student_dashboard"))
    return render_template("home.html")


@app.route("/register", methods=["GET", "POST"])
def register():
    if request.method == "POST":
        name = request.form.get("name", "").strip()
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        if not name or len(name) > 100 or "@" not in email or len(email) > 254:
            flash("Enter a valid name and email address.", "error")
        elif len(password) < 8:
            flash("Password must be at least 8 characters.", "error")
        else:
            try:
                with db() as con:
                    con.execute(
                        """INSERT INTO users (name,email,password_hash,role,approved,created_at)
                           VALUES (?,?,?,'student',0,?)""",
                        (name, email, generate_password_hash(password), utcnow().isoformat()),
                    )
                flash("Request received. Your teacher will approve your account.", "success")
                return redirect(url_for("login"))
            except sqlite3.IntegrityError:
                flash("An account request already exists for that email.", "error")
    return render_template("register.html")


@app.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        with db() as con:
            user = con.execute("SELECT * FROM users WHERE email=? AND role='student'", (email,)).fetchone()
            if not user:
                flash("Email or password is incorrect.", "error")
            elif user["locked_until"] and datetime.fromisoformat(user["locked_until"]) > utcnow():
                flash("Too many attempts. Try again after the 15-minute lockout.", "error")
            elif not check_password_hash(user["password_hash"], password):
                attempts = user["failed_attempts"] + 1
                locked_until = (utcnow() + timedelta(minutes=15)).isoformat() if attempts >= 5 else None
                con.execute(
                    "UPDATE users SET failed_attempts=?, locked_until=? WHERE id=?",
                    (attempts, locked_until, user["id"]),
                )
                flash("Email or password is incorrect." if attempts < 5
                      else "Too many attempts. Try again in 15 minutes.", "error")
            elif not user["approved"]:
                flash("Your account is awaiting teacher approval.", "info")
            else:
                con.execute("UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=?", (user["id"],))
                session.clear()
                session["user_id"] = user["id"]
                return redirect(url_for("student_dashboard"))
    return render_template("login.html")


@app.route("/admin/login", methods=["GET", "POST"])
def admin_login():
    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        with db() as con:
            user = con.execute("SELECT * FROM users WHERE email=? AND role='admin'", (email,)).fetchone()
            if not user:
                flash("Email or password is incorrect.", "error")
            elif user["locked_until"] and datetime.fromisoformat(user["locked_until"]) > utcnow():
                flash("Too many attempts. Try again after the 15-minute lockout.", "error")
            elif not check_password_hash(user["password_hash"], password):
                attempts = user["failed_attempts"] + 1
                locked_until = (utcnow() + timedelta(minutes=15)).isoformat() if attempts >= 5 else None
                con.execute(
                    "UPDATE users SET failed_attempts=?, locked_until=? WHERE id=?",
                    (attempts, locked_until, user["id"]),
                )
                flash("Email or password is incorrect." if attempts < 5
                      else "Too many attempts. Try again in 15 minutes.", "error")
            else:
                con.execute("UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=?", (user["id"],))
                session.clear()
                session["user_id"] = user["id"]
                return redirect(url_for("admin_dashboard"))
    return render_template("admin_login.html")


@app.post("/logout")
@login_required()
def logout():
    session.clear()
    return redirect(url_for("home"))


@app.route("/admin")
@login_required("admin")
def admin_dashboard():
    with db() as con:
        requests_list = con.execute(
            "SELECT id,name,email,created_at FROM users WHERE role='student' AND approved=0 ORDER BY created_at"
        ).fetchall()
        students = con.execute(
            "SELECT id,name,email FROM users WHERE role='student' AND approved=1 ORDER BY name"
        ).fetchall()
        exams = con.execute(
            """SELECT e.*, COUNT(q.id) AS question_count FROM exams e LEFT JOIN questions q
               ON q.exam_id=e.id GROUP BY e.id ORDER BY e.created_at DESC"""
        ).fetchall()
        scores = con.execute(
            """SELECT u.name, u.email, e.id AS exam_id, e.title AS exam_title,
               s.objective_score, s.total_objective_marks
               FROM submissions s
               JOIN users u ON u.id=s.student_id
               JOIN exams e ON e.id=s.exam_id
               ORDER BY s.submitted_at DESC LIMIT 10"""
        ).fetchall()
    return render_template("admin_dashboard.html", requests=requests_list, students=students, exams=exams, scores=scores)


@app.post("/admin/students/<int:student_id>/approve")
@login_required("admin")
def approve_student(student_id):
    with db() as con:
        student = con.execute(
            "SELECT id,name,email FROM users WHERE id=? AND role='student'", (student_id,)
        ).fetchone()
        if not student:
            abort(404)
        con.execute("UPDATE users SET approved=1 WHERE id=?", (student_id,))
    try:
        send_email(student["email"], "Your ExamMate account is approved",
                   f"Hello {student['name']},\n\nYour ExamMate account has been approved. You can now sign in.")
        flash(f"{student['name']} approved and notified by email.", "success")
    except (OSError, RuntimeError, ValueError, smtplib.SMTPException) as exc:
        app.logger.warning("Approval email could not be sent: %s", exc)
        flash(f"{student['name']} approved, but the email could not be sent. Check SMTP settings.", "warning")
    return redirect(url_for("admin_dashboard"))


@app.post("/admin/students/<int:student_id>/reset")
@login_required("admin")
def reset_student_password(student_id):
    temporary = secrets.token_urlsafe(9)
    with db() as con:
        student = con.execute(
            "SELECT id,name,email FROM users WHERE id=? AND role='student' AND approved=1",
            (student_id,),
        ).fetchone()
        if not student:
            abort(404)
        con.execute(
            "UPDATE users SET password_hash=?, failed_attempts=0, locked_until=NULL WHERE id=?",
            (generate_password_hash(temporary), student_id),
        )
    try:
        send_email(student["email"], "Your ExamMate temporary password",
                   f"Hello {student['name']},\n\nYour temporary password is: {temporary}\n\nSign in and change it with your teacher's help.")
        flash(f"Temporary password emailed to {student['email']}.", "success")
    except (OSError, RuntimeError, ValueError, smtplib.SMTPException) as exc:
        app.logger.warning("Password reset email could not be sent: %s", exc)
        flash(f"Email failed. Temporary password for {student['name']}: {temporary}", "warning")
    return redirect(url_for("admin_dashboard"))


@app.post("/admin/students/<int:student_id>/remove")
@login_required("admin")
def remove_student(student_id):
    with db() as con:
        cursor = con.execute("DELETE FROM users WHERE id=? AND role='student'", (student_id,))
        if not cursor.rowcount:
            abort(404)
    flash("Student account and associated scores were removed.", "success")
    return redirect(url_for("admin_dashboard"))


@app.route("/admin/exams/new", methods=["GET", "POST"])
@login_required("admin")
def create_exam():
    if request.method == "POST":
        title, subject = request.form.get("title", "").strip(), request.form.get("subject", "").strip()
        if not title or not subject:
            flash("Exam title and subject are required.", "error")
        else:
            with db() as con:
                cursor = con.execute(
                    """INSERT INTO exams(title,subject,topic,instructions,status,created_at)
                       VALUES(?,?,?,?, 'draft', ?)""",
                    (title, subject, request.form.get("topic", "").strip(),
                     request.form.get("instructions", "").strip(), utcnow().isoformat()),
                )
                exam_id = cursor.lastrowid
            return redirect(url_for("edit_exam", exam_id=exam_id))
    return render_template("exam_new.html")


@app.route("/admin/exams/<int:exam_id>", methods=["GET", "POST"])
@login_required("admin")
def edit_exam(exam_id):
    exam = get_exam(exam_id)
    if request.method == "POST":
        if exam["status"] != "draft":
            flash("Published exams are read-only.", "error")
            return redirect(url_for("edit_exam", exam_id=exam_id))
        if request.form.get("action") == "update":
            title, subject = request.form.get("title", "").strip(), request.form.get("subject", "").strip()
            if not title or not subject:
                flash("Exam title and subject are required.", "error")
            else:
                with db() as con:
                    con.execute("UPDATE exams SET title=?,subject=?,topic=?,instructions=? WHERE id=?",
                                (title, subject, request.form.get("topic", "").strip(),
                                 request.form.get("instructions", "").strip(), exam_id))
                flash("Exam details saved.", "success")
            return redirect(url_for("edit_exam", exam_id=exam_id))
        try:
            payload = question_payload(request.form)
            save_question(exam_id, payload)
            flash("Question added.", "success")
        except ValueError as exc:
            flash(str(exc), "error")
        return redirect(url_for("edit_exam", exam_id=exam_id))
    with db() as con:
        questions = con.execute(
            "SELECT * FROM questions WHERE exam_id=? ORDER BY position,id", (exam_id,)
        ).fetchall()
        bank = con.execute(
            """SELECT q.*, e.title AS exam_title FROM questions q JOIN exams e ON e.id=q.exam_id
               WHERE e.status='published' AND q.exam_id != ? ORDER BY e.title,q.position""",
            (exam_id,),
        ).fetchall()
    return render_template("exam_edit.html", exam=exam, questions=questions, bank=bank)


@app.post("/admin/exams/<int:exam_id>/questions/<int:question_id>/edit")
@login_required("admin")
def update_question(exam_id, question_id):
    exam = get_exam(exam_id)
    question = get_question(question_id)
    if exam["status"] != "draft" or question["exam_id"] != exam_id:
        abort(404)
    try:
        save_question(exam_id, question_payload(request.form), question_id)
        flash("Question updated.", "success")
    except ValueError as exc:
        flash(str(exc), "error")
    return redirect(url_for("edit_exam", exam_id=exam_id))


@app.post("/admin/exams/<int:exam_id>/questions/<int:question_id>/delete")
@login_required("admin")
def delete_question(exam_id, question_id):
    if get_exam(exam_id)["status"] != "draft":
        abort(403)
    with db() as con:
        con.execute("DELETE FROM questions WHERE id=? AND exam_id=?", (question_id, exam_id))
    return redirect(url_for("edit_exam", exam_id=exam_id))


@app.post("/admin/exams/<int:exam_id>/bank/<int:question_id>")
@login_required("admin")
def copy_bank_question(exam_id, question_id):
    exam = get_exam(exam_id)
    if exam["status"] != "draft":
        abort(403)
    with db() as con:
        source = con.execute(
            """SELECT q.* FROM questions q JOIN exams e ON e.id=q.exam_id
               WHERE q.id=? AND e.status='published'""", (question_id,)
        ).fetchone()
        if not source:
            abort(404)
        position = con.execute("SELECT COALESCE(MAX(position),0)+1 FROM questions WHERE exam_id=?",
                               (exam_id,)).fetchone()[0]
        con.execute(
            """INSERT INTO questions(exam_id,kind,prompt,option_a,option_b,option_c,option_d,
               correct_answer,marks,position) VALUES(?,?,?,?,?,?,?,?,?,?)""",
            (exam_id, source["kind"], source["prompt"], source["option_a"], source["option_b"],
             source["option_c"], source["option_d"], source["correct_answer"], source["marks"], position),
        )
    flash("Question copied from the published question bank.", "success")
    return redirect(url_for("edit_exam", exam_id=exam_id))


@app.post("/admin/exams/<int:exam_id>/ai-draft")
@login_required("admin")
def ai_draft(exam_id):
    exam = get_exam(exam_id)
    if exam["status"] != "draft":
        abort(403)
    api_key = os.environ.get("OPENAI_API_KEY")
    if not api_key:
        flash("AI drafting is unavailable until OPENAI_API_KEY is configured.", "error")
        return redirect(url_for("edit_exam", exam_id=exam_id))
    topic = request.form.get("topic", "").strip() or exam["topic"] or exam["subject"]
    try:
        prompt = (
            "Create three age-appropriate multiple-choice questions for a basic-school exam "
            f"in Ghana about: {topic}. Return a JSON object with a 'questions' array; each item "
            "must contain prompt, options (exactly four strings), correct_answer (A, B, C, or D), "
            "and marks (integer)."
        )
        payload = json.dumps({
            "model": os.environ.get("OPENAI_MODEL", "gpt-4o-mini"),
            "messages": [{"role": "user", "content": prompt}],
            "response_format": {"type": "json_object"},
        }).encode()
        req = urllib.request.Request(
            "https://api.openai.com/v1/chat/completions",
            data=payload,
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=30) as response:
            result = json.loads(response.read())
        content = json.loads(result["choices"][0]["message"]["content"])
        questions = content.get("questions", content if isinstance(content, list) else [])
        if not isinstance(questions, list) or not questions:
            raise ValueError("The AI response did not contain a question list.")
        for item in questions:
            options = item["options"]
            payload = question_payload({
                "kind": "objective", "prompt": item["prompt"], "option_a": options[0],
                "option_b": options[1], "option_c": options[2], "option_d": options[3],
                "correct_answer": item["correct_answer"], "marks": str(item.get("marks", 1)),
            })
            save_question(exam_id, payload)
        flash(f"Added {len(questions)} AI-drafted questions. Review them before publishing.", "success")
    except (KeyError, IndexError, TypeError, ValueError, urllib.error.URLError, TimeoutError) as exc:
        app.logger.warning("AI question drafting failed: %s", exc)
        flash("Could not draft questions. Check the AI response and API configuration, then try again.", "error")
    return redirect(url_for("edit_exam", exam_id=exam_id))


@app.post("/admin/exams/<int:exam_id>/publish")
@login_required("admin")
def publish_exam(exam_id):
    exam = get_exam(exam_id)
    with db() as con:
        count = con.execute("SELECT COUNT(*) FROM questions WHERE exam_id=?", (exam_id,)).fetchone()[0]
        if exam["status"] != "draft" or count < 1:
            flash("Add at least one question before publishing.", "error")
        else:
            con.execute("UPDATE exams SET status='published' WHERE id=?", (exam_id,))
            flash("Exam published and visible to students.", "success")
    return redirect(url_for("admin_dashboard"))


@app.post("/admin/exams/<int:exam_id>/delete")
@login_required("admin")
def delete_exam(exam_id):
    with db() as con:
        con.execute("DELETE FROM exams WHERE id=?", (exam_id,))
    flash("Exam and associated submissions were removed.", "success")
    return redirect(url_for("admin_dashboard"))


@app.get("/admin/exams/<int:exam_id>/preview")
@login_required("admin")
def preview_exam(exam_id):
    exam = get_exam(exam_id)
    with db() as con:
        questions = con.execute(
            "SELECT * FROM questions WHERE exam_id=? ORDER BY position,id", (exam_id,)
        ).fetchall()
    return render_template("exam_take.html", exam=exam, questions=questions, preview=True)


@app.get("/admin/exams/<int:exam_id>/export")
@login_required("admin")
def export_exam(exam_id):
    exam = get_exam(exam_id)
    with db() as con:
        questions = con.execute("SELECT * FROM questions WHERE exam_id=? ORDER BY position,id",
                                (exam_id,)).fetchall()
    document = Document()
    document.add_heading(exam["title"], 0)
    document.add_paragraph(f"Subject: {exam['subject']}")
    document.add_paragraph(exam["instructions"])
    document.add_heading("Questions", level=1)
    for number, question in enumerate(questions, 1):
        document.add_paragraph(f"{number}. {question['prompt']} ({question['marks']} marks)")
        if question["kind"] == "objective":
            for letter in "ABCD":
                document.add_paragraph(f"{letter}. {question['option_' + letter.lower()]}", style="List Bullet")
    document.add_page_break()
    document.add_heading("Marking scheme", 0)
    for number, question in enumerate(questions, 1):
        answer = question["correct_answer"] or "Written response — teacher marked"
        document.add_paragraph(f"{number}. {answer} ({question['marks']} marks)")
    output = io.BytesIO()
    document.save(output)
    response = make_response(output.getvalue())
    response.headers["Content-Type"] = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    response.headers["Content-Disposition"] = f'attachment; filename="exam-{exam_id}.docx"'
    return response


@app.get("/admin/exams/<int:exam_id>/scores")
@login_required("admin")
def exam_scores(exam_id):
    exam = get_exam(exam_id)
    with db() as con:
        scores = con.execute(
            """SELECT s.id AS submission_id,s.objective_score,s.total_objective_marks,s.submitted_at,
               u.name,u.email FROM submissions s JOIN users u ON u.id=s.student_id
               WHERE s.exam_id=? ORDER BY s.submitted_at DESC""", (exam_id,)
        ).fetchall()
        answers = con.execute(
            """SELECT a.submission_id,a.answer,q.prompt,q.kind,q.marks FROM answers a
               JOIN questions q ON q.id=a.question_id JOIN submissions s ON s.id=a.submission_id
               WHERE s.exam_id=? ORDER BY a.submission_id,q.position""", (exam_id,)
        ).fetchall()
    answer_map = {}
    for answer in answers:
        answer_map.setdefault(answer["submission_id"], []).append(answer)
    return render_template("scores.html", exam=exam, scores=scores, answer_map=answer_map)


@app.get("/admin/exams/<int:exam_id>/scores.csv")
@login_required("admin")
def download_scores(exam_id):
    exam = get_exam(exam_id)
    with db() as con:
        rows = con.execute(
            """SELECT u.name,u.email,s.objective_score,s.total_objective_marks,s.submitted_at
               FROM submissions s JOIN users u ON u.id=s.student_id WHERE s.exam_id=?
               ORDER BY u.name""", (exam_id,)
        ).fetchall()
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["Student name", "Email", "Objective score", "Objective marks", "Submitted at"])
    for row in rows:
        writer.writerow([
            "'" + value if isinstance(value, str) and value.startswith(("=", "+", "-", "@", "\t", "\r")) else value
            for value in row
        ])
    response = make_response("\ufeff" + output.getvalue())
    response.headers["Content-Type"] = "text/csv; charset=utf-8"
    response.headers["Content-Disposition"] = f'attachment; filename="exam-{exam_id}-scores.csv"'
    return response


@app.get("/student")
@login_required("student")
def student_dashboard():
    user = current_user()
    with db() as con:
        exams = con.execute(
            """SELECT e.*, COUNT(q.id) AS question_count, s.id AS submission_id,
               s.objective_score,s.total_objective_marks FROM exams e
               LEFT JOIN questions q ON q.exam_id=e.id
               LEFT JOIN submissions s ON s.exam_id=e.id AND s.student_id=?
               WHERE e.status='published' GROUP BY e.id ORDER BY e.created_at DESC""",
            (user["id"],),
        ).fetchall()
    return render_template("student_dashboard.html", user=user, exams=exams)


@app.route("/student/exams/<int:exam_id>", methods=["GET", "POST"])
@login_required("student")
def take_exam(exam_id):
    user = current_user()
    exam = get_exam(exam_id)
    if exam["status"] != "published":
        abort(404)
    with db() as con:
        existing = con.execute("SELECT id FROM submissions WHERE student_id=? AND exam_id=?",
                               (user["id"], exam_id)).fetchone()
        questions = con.execute(
            "SELECT id,kind,prompt,option_a,option_b,option_c,option_d,marks FROM questions WHERE exam_id=? ORDER BY position,id",
            (exam_id,),
        ).fetchall()
    if existing:
        flash("You have already submitted this exam.", "info")
        return redirect(url_for("student_dashboard"))
    if request.method == "POST":
        score = total = 0
        answers = []
        for question in questions:
            value = request.form.get(f"question_{question['id']}", "").strip()
            if question["kind"] == "objective":
                if value not in ("", "A", "B", "C", "D"):
                    abort(400, "Invalid answer option.")
                total += question["marks"]
                with db() as con:
                    correct = con.execute("SELECT correct_answer FROM questions WHERE id=?",
                                          (question["id"],)).fetchone()["correct_answer"]
                if value and value == correct:
                    score += question["marks"]
            answers.append((question["id"], value))
        try:
            with db() as con:
                cursor = con.execute(
                    """INSERT INTO submissions(student_id,exam_id,objective_score,total_objective_marks,submitted_at)
                       VALUES(?,?,?,?,?)""",
                    (user["id"], exam_id, score, total, utcnow().isoformat()),
                )
                submission_id = cursor.lastrowid
                con.executemany("INSERT INTO answers(submission_id,question_id,answer) VALUES(?,?,?)",
                                [(submission_id, question_id, answer) for question_id, answer in answers])
        except sqlite3.IntegrityError:
            flash("Your submission was already recorded.", "info")
            return redirect(url_for("student_dashboard"))
        flash(f"Submitted. Your objective score is {score} out of {total}.", "success")
        return redirect(url_for("student_dashboard"))
    return render_template("exam_take.html", exam=exam, questions=questions, preview=False)


@app.errorhandler(403)
def forbidden(_error):
    return render_template("error.html", code=403, message="You do not have permission to view this page."), 403


@app.errorhandler(404)
def not_found(_error):
    return render_template("error.html", code=404, message="This page could not be found."), 404


init_db()

if __name__ == "__main__":
    app.run(debug=os.environ.get("FLASK_DEBUG", "").lower() == "true")
