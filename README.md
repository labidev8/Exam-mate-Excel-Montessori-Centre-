# ExamMate

ExamMate is a server-backed exam app for Ghanaian basic schools. It has three separate roles:

- **Administrator:** creates teacher and student accounts, assigns students to teachers, and shares temporary passwords manually.
- **Teacher:** sees only their assigned students and their own exams, submissions, and scores. Teachers create exams from topics and review AI-drafted questions and answer keys before publishing.
- **Student:** sees only published exams set by their assigned teacher, submits each exam once, and sees their objective score.

There is no public registration and the app does not send emails. The administrator enters the email address for each account and shares the generated sign-in details using the school's approved channel.

## Run locally

Requires Node.js 20 or newer. No package installation is needed.

1. Open a terminal in the project folder.
2. Set the first administrator's login:

   ```sh
   export ADMIN_EMAIL="admin@your-school.edu.gh"
   export ADMIN_PASSWORD="use-a-private-password"
   ```

3. (Optional) Enable automatic question drafting by setting an OpenAI API key:

   ```sh
   export OPENAI_API_KEY="your-openai-api-key"
   export OPENAI_MODEL="gpt-4o-mini"
   ```

4. Start ExamMate and open <http://localhost:3000>:

   ```sh
   npm start
   ```

The first run creates `data/exammate.json` with restricted file permissions. Keep this file on persistent storage and back it up securely; it contains account and student records. Set `EXAMMATE_DATA_FILE` to use a different location. Do not commit this file.

## Create accounts and classes

Sign in using the administrator credentials configured above. Create teacher accounts, then create student accounts and select each student's teacher. ExamMate generates a temporary password and shows it to the administrator once; share the email/login and password privately. Students may use their own or a parent's email address. The teacher dashboard never shows unassigned students or students assigned to another teacher.

## AI questions

When a teacher creates an exam with a topic, ExamMate automatically asks the configured AI provider to draft questions and suggested answers. Drafting failures are shown to the teacher and do not discard the exam. Teachers can edit, add, remove, and manually review each generated question and correct answer. Objective answers are marked automatically after submission; written answers are available for teacher review. AI output is a draft and must be checked before publishing.

## Put it online

1. Create a Node.js web service from this repository on a host that supports Node 20+ and persistent storage; use `npm start` as its start command.
2. Set `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and (if used) `OPENAI_API_KEY` in the host's secret/environment settings.
3. Set `NODE_ENV=production`, enable HTTPS, and attach a persistent disk for `data/exammate.json` (or set `EXAMMATE_DATA_FILE` to a file on that disk).
4. Point your domain at the service and open it to sign in as the administrator.

Use a single app instance with this JSON-file store. For multi-instance or high-availability hosting, migrate to a transactional database before scaling. Do not deploy this server as a static GitHub Pages site.

## Security and testing

- Passwords use scrypt hashes. Sign-in locks for 15 minutes after five incorrect passwords. Session cookies are HTTP-only and same-site, and write requests verify the request origin.
- Server endpoints check the user's role on every request. Teachers are limited to their own exams and currently assigned students; students are limited to their own submissions and their assigned teacher's published exams. Correct answers are never included in student responses.
- Student records contain only name, email, teacher assignment, password hash, and authentication state. Administrator and AI credentials belong in the host's secret settings, never in source control.

Run the integration tests with:

```sh
npm test
```

AI question generation requires an OpenAI API key; without it, the teacher sees an error and can continue editing the saved exam manually.
