# ExamMate

ExamMate is a phone-friendly exam app for Ghanaian basic schools, with separate teacher and student accounts. It stores accounts, exams, and results on the server instead of in the browser.

## Run locally

Requires Node.js 20 or newer. No package installation is needed.

1. Open a terminal in the project folder.
2. Set the first teacher account's credentials (use a private password of at least 8 characters):

   ```sh
   export ADMIN_EMAIL="teacher@your-school.edu.gh"
   export ADMIN_PASSWORD="use-a-private-password"
   ```

3. Start ExamMate:

   ```sh
   npm start
   ```

4. Open <http://localhost:3000>. Sign in with the teacher credentials above. Students can request accounts from the home page; the teacher approves them.

The first run creates `data/exammate.json` with restricted file permissions. Keep this file on persistent storage and back it up securely. It contains password hashes and student records. Set `EXAMMATE_DATA_FILE` to use a different location. Do not commit the data file.

## Email and AI configuration

Email delivery uses the Resend API. Configure a verified sender and API key in the server environment to email account approvals and temporary passwords:

```sh
export RESEND_API_KEY="your-resend-api-key"
export EMAIL_FROM="ExamMate <no-reply@your-verified-domain.example>"
export APP_URL="https://exams.your-school.edu.gh"
```

If email is unavailable, approval still succeeds and the teacher sees a delivery warning. A password reset updates the password first; if its email fails, the teacher sees an error and should contact the student securely. AI question drafting uses the OpenAI API and is optional:

```sh
export OPENAI_API_KEY="your-openai-api-key"
export OPENAI_MODEL="gpt-4o-mini"
```

AI questions are drafts, not approved content. Teachers must review them before publishing.

## Put it online

1. Create a Node.js web service from this repository on a host that supports Node 20+ and persistent storage; use `npm start` as its start command.
2. Add `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and the email settings above as host secrets/environment variables. Add `OPENAI_API_KEY` if you want AI drafting.
3. Set `NODE_ENV=production`, enable HTTPS, and attach a persistent disk for `data/exammate.json` (or set `EXAMMATE_DATA_FILE` to a file on that disk).
4. Point your domain at the service and open it to create the first admin account on startup.

Use a single app instance with this JSON-file store; for multi-instance/high-availability hosting, migrate the store to a transactional database before scaling. Do not deploy this server as a static GitHub Pages site.

## Features and safety

- Teacher-only sign-in, student account requests and approvals, reset/remove tools, exam drafts, publishing, previews, question bank, a combined Word-compatible exam and marking-scheme download, written responses, and CSV results.
- Student-only published exams, blank-by-default objective choices, written answers, one submission per exam, and objective scores. Correct answers are never included in student API responses.
- Passwords use scrypt hashes. Sign-in locks for 15 minutes after five incorrect passwords. Session cookies are HTTP-only and same-site, and write requests verify the request origin.
- Student profile data is limited to name, email, password hash, approval and authentication state. Email/API credentials belong in the host's secret settings, never in source control.

## Test

```sh
npm test
```

Live email delivery and AI drafting need valid provider credentials; the tests exercise their unconfigured behavior and the remaining core account, role, exam, and submission flows locally.
