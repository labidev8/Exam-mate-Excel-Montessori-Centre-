import os
import tempfile
import unittest
from unittest.mock import patch

TEMP_DIR = tempfile.TemporaryDirectory()
os.environ.update({
    "DATABASE_PATH": os.path.join(TEMP_DIR.name, "test.sqlite3"),
    "ADMIN_NAME": "Teacher",
    "ADMIN_EMAIL": "teacher@test.local",
    "ADMIN_PASSWORD": "teacher-password-123",
    "SECRET_KEY": "test-key-not-for-production",
})

import app as exam_app


class ExamMateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        exam_app.app.config.update(TESTING=True)

    def setUp(self):
        self.client = exam_app.app.test_client()
        with exam_app.db() as con:
            con.execute("DELETE FROM submissions")
            con.execute("DELETE FROM answers")
            con.execute("DELETE FROM questions")
            con.execute("DELETE FROM exams")
            con.execute("DELETE FROM users WHERE role='student'")
            con.execute(
                "UPDATE users SET failed_attempts=0,locked_until=NULL WHERE role='admin'"
            )

    def token(self):
        with self.client.session_transaction() as state:
            return state.get("_csrf_token")

    def post(self, url, data=None, follow_redirects=True):
        data = dict(data or {})
        data["_csrf_token"] = self.token()
        return self.client.post(url, data=data, follow_redirects=follow_redirects)

    def register_and_approve(self, email="student@test.local"):
        self.client.get("/register")
        response = self.post("/register", {
            "name": "Ama Mensah", "email": email, "password": "student-password",
        })
        self.assertIn(b"teacher will approve", response.data)
        with exam_app.db() as con:
            student = con.execute("SELECT id FROM users WHERE email=?", (email,)).fetchone()
        self.admin_login()
        with patch.object(exam_app, "send_email") as send:
            response = self.post(f"/admin/students/{student['id']}/approve")
        self.assertIn(b"approved", response.data)
        send.assert_called_once()
        return student["id"]

    def make_exam(self, title="Science quiz"):
        self.client.get("/admin/exams/new")
        response = self.post("/admin/exams/new", {"title": title, "subject": "Science", "topic": "Plants"})
        self.assertEqual(response.status_code, 200)
        with exam_app.db() as con:
            return con.execute("SELECT id FROM exams WHERE title=?", (title,)).fetchone()["id"]

    def add_objective(self, exam_id, prompt="Which is a plant?", correct="A"):
        return self.post(f"/admin/exams/{exam_id}", {
            "kind": "objective", "prompt": prompt, "option_a": "Mango", "option_b": "Stone",
            "option_c": "Chair", "option_d": "River", "correct_answer": correct, "marks": "2",
        })

    def admin_login(self):
        self.client.get("/admin/login")
        return self.post("/admin/login", {
            "email": "teacher@test.local", "password": "teacher-password-123",
        })

    def test_signup_requires_approval_and_eight_character_password(self):
        self.client.get("/register")
        response = self.post("/register", {
            "name": "Ama", "email": "ama@test.local", "password": "password123",
        })
        self.assertIn(b"teacher will approve", response.data)
        with exam_app.db() as con:
            self.assertEqual(con.execute("SELECT approved FROM users WHERE email='ama@test.local'").fetchone()[0], 0)
        self.client.get("/register")
        response = self.post("/register", {
            "name": "A", "email": "short@test.local", "password": "short",
        })
        self.assertIn(b"at least 8 characters", response.data)
        self.client.get("/login")
        response = self.post("/login", {"email": "ama@test.local", "password": "password123"})
        self.assertIn(b"awaiting teacher approval", response.data)

    def test_approval_publish_submit_and_hide_answer_key(self):
        student_id = self.register_and_approve()
        self.post("/logout")
        self.admin_login()
        exam_id = self.make_exam()
        self.add_objective(exam_id)
        self.post(f"/admin/exams/{exam_id}", {
            "kind": "written", "prompt": "Name one part of a plant.", "marks": "3",
        })
        self.post(f"/admin/exams/{exam_id}/publish")
        self.post("/logout")
        self.client.get("/login")
        self.post("/login", {"email": "student@test.local", "password": "student-password"})
        with exam_app.db() as con:
            question_id = con.execute("SELECT id FROM questions WHERE exam_id=?", (exam_id,)).fetchone()[0]
        page = self.client.get(f"/student/exams/{exam_id}")
        self.assertNotIn(b"correct_answer", page.data)
        self.assertNotIn(b"checked", page.data)
        with exam_app.db() as con:
            written_id = con.execute(
                "SELECT id FROM questions WHERE exam_id=? AND kind='written'", (exam_id,)
            ).fetchone()[0]
        response = self.post(f"/student/exams/{exam_id}", {
            f"question_{question_id}": "A", f"question_{written_id}": "The root takes in water.",
        })
        self.assertIn(b"2 out of 2", response.data)
        with exam_app.db() as con:
            score = con.execute(
                "SELECT objective_score,total_objective_marks FROM submissions WHERE student_id=?",
                (student_id,),
            ).fetchone()
            written_answer = con.execute(
                """SELECT a.answer FROM answers a JOIN submissions s ON s.id=a.submission_id
                   WHERE s.student_id=? AND a.question_id=?""", (student_id, written_id)
            ).fetchone()["answer"]
        self.assertEqual(tuple(score), (2, 2))
        self.assertEqual(written_answer, "The root takes in water.")
        self.assertEqual(self.post(f"/student/exams/{exam_id}").status_code, 200)

    def test_password_reset_fallback_and_removal_cascades_scores(self):
        student_id = self.register_and_approve()
        with exam_app.db() as con:
            con.execute(
                """INSERT INTO exams(title,subject,status,created_at) VALUES('Quiz','Math','published','now')"""
            )
            exam_id = con.execute("SELECT id FROM exams WHERE title='Quiz'").fetchone()["id"]
            con.execute(
                """INSERT INTO questions(exam_id,kind,prompt,marks,position)
                   VALUES(?,'written','Test response',1,1)""", (exam_id,)
            )
            question_id = con.execute("SELECT id FROM questions WHERE exam_id=?", (exam_id,)).fetchone()["id"]
            cursor = con.execute(
                "INSERT INTO submissions(student_id,exam_id,submitted_at) VALUES(?,?,?)",
                (student_id, exam_id, "now"),
            )
            con.execute("INSERT INTO answers(submission_id,question_id,answer) VALUES(?,?,?)",
                        (cursor.lastrowid, question_id, "A written response"))
        with patch.object(exam_app, "send_email", side_effect=RuntimeError("SMTP offline")):
            response = self.post(f"/admin/students/{student_id}/reset")
        text = response.get_data(as_text=True)
        self.assertIn("Temporary password for Ama Mensah:", text)
        temporary = text.split("Temporary password for Ama Mensah: ", 1)[1].split("<", 1)[0].strip()
        with exam_app.db() as con:
            password_hash = con.execute("SELECT password_hash FROM users WHERE id=?", (student_id,)).fetchone()[0]
            self.assertTrue(exam_app.check_password_hash(password_hash, temporary))
        self.post(f"/admin/students/{student_id}/remove")
        with exam_app.db() as con:
            self.assertIsNone(con.execute("SELECT id FROM users WHERE id=?", (student_id,)).fetchone())
            self.assertEqual(con.execute("SELECT COUNT(*) FROM submissions WHERE student_id=?", (student_id,)).fetchone()[0], 0)
            self.assertEqual(con.execute("SELECT COUNT(*) FROM answers").fetchone()[0], 0)

    def test_question_bank_and_score_download(self):
        student_id = self.register_and_approve()
        self.post("/logout")
        self.admin_login()
        first = self.make_exam("Published source")
        self.add_objective(first, "Source question")
        self.post(f"/admin/exams/{first}/publish")
        second = self.make_exam("New draft")
        self.assertIn(b"Source question", self.client.get(f"/admin/exams/{second}").data)
        with exam_app.db() as con:
            question_id = con.execute("SELECT id FROM questions WHERE exam_id=?", (first,)).fetchone()[0]
        self.post(f"/admin/exams/{second}/bank/{question_id}")
        with exam_app.db() as con:
            self.assertEqual(con.execute("SELECT COUNT(*) FROM questions WHERE exam_id=?", (second,)).fetchone()[0], 1)
            con.execute("INSERT INTO submissions(student_id,exam_id,objective_score,total_objective_marks,submitted_at) VALUES(?,?,?,?,?)",
                        (student_id, first, 2, 2, "now"))
        response = self.client.get(f"/admin/exams/{first}/scores.csv")
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"Student name,Email,Objective score,Objective marks", response.data)
        self.assertIn(b"student@test.local", response.data)
        document = self.client.get(f"/admin/exams/{first}/export")
        self.assertEqual(document.status_code, 200)
        self.assertEqual(
            document.headers["Content-Type"],
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        )
        self.assertTrue(document.data.startswith(b"PK"))

    def test_signin_locks_after_five_wrong_passwords(self):
        self.client.get("/register")
        self.post("/register", {
            "name": "Ama", "email": "locked@test.local", "password": "password123",
        })
        for _ in range(5):
            self.client.get("/login")
            response = self.post("/login", {"email": "locked@test.local", "password": "wrong-password"})
        self.assertIn(b"15 minutes", response.data)
        self.client.get("/login")
        response = self.post("/login", {"email": "locked@test.local", "password": "password123"})
        self.assertIn(b"15-minute lockout", response.data)

    def test_csrf_and_role_protection(self):
        self.client.get("/admin/login")
        self.assertEqual(self.client.post("/admin/exams/new", data={}).status_code, 400)
        self.register_and_approve()
        self.post("/logout")
        self.client.get("/login")
        self.post("/login", {"email": "student@test.local", "password": "student-password"})
        self.assertEqual(self.client.get("/admin").status_code, 403)


if __name__ == "__main__":
    unittest.main()
