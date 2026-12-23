# ExamMate

ExamMate is a server-backed exam app for Ghanaian basic schools. It has three separate roles:

- **Administrator:** creates teacher and student accounts, assigns students to teachers, and shares passwords manually.
- **Teacher:** sees only their assigned students and their own exams, submissions, and scores. Teachers create exams from topics and review AI-drafted questions and answer keys before publishing.
- **Student:** sees only published exams set by their assigned teacher, submits each exam once, and sees their full result once it is marked.
- **Messages:** teachers and their assigned students can message each other, and so can the administrator and teachers. Students cannot message the administrator.

There is no public registration and the app does not send emails. Account emails are made from names, and the administrator shares the generated sign-in details using the school's approved channel.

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
   # Or use Google Gemini, which has a free tier. It is preferred when set.
   export GEMINI_API_KEY="your-gemini-api-key"
   ```

4. Start ExamMate and open <http://localhost:3000>:

   ```sh
   npm start
   ```

The first run creates `data/exammate.json` with restricted file permissions. Keep this file on persistent storage and back it up securely; it contains account and student records. Set `EXAMMATE_DATA_FILE` to use a different location. Do not commit this file.

## Create accounts and classes

Sign in using the administrator credentials configured above. Create teacher accounts, then create student accounts and select each student's teacher. Each account's email is the person's name in small letters at `excelmontessori.edu`. The administrator chooses a password (or leaves it blank to generate one); it stays the same until the administrator changes it. Student passwords stay visible on the administrator panel; teacher passwords are shown once. The teacher dashboard never shows unassigned students or students assigned to another teacher.

## AI questions

When a teacher creates an exam from a topic, typed or pasted text, or a Word (.docx) or PDF file (up to 8 MB), ExamMate automatically asks the configured AI provider to draft questions and suggested answers. An uploaded file gives 30 objective and 20 written questions. Drafting failures are shown to the teacher and do not discard the exam. Teachers can edit, add, remove, and manually review each generated question and correct answer. Objective answers are marked automatically after submission. The AI suggests marks and feedback for written answers and advises the teacher what to do next; As soon as both parts are marked, pupils see their total score, where they went wrong and the right answers. The teacher then reviews the marks and sends feedback. Unsaved entries are kept in the browser until they are saved. AI output is a draft and must be checked before publishing.

## Install as an app

ExamMate installs from the browser on phones and computers. On Android and desktop Chrome or Edge, press **Install app**. On iPhone and iPad, open the site in Safari, tap Share, then **Add to Home Screen**. Installing needs HTTPS (or `localhost`). The app opens without a connection, but signing in and exams need one.

## Deploy to Railway

1. In Railway, create a project and deploy this GitHub repository as a service. The included `railway.json` configures the Node.js build, `npm start`, and a health check.
2. In the service's Variables settings, add `ADMIN_EMAIL` and a private `ADMIN_PASSWORD` of at least 8 characters. Optionally add `GEMINI_API_KEY` (free key from Google AI Studio) or `OPENAI_API_KEY`.
3. Add a Railway volume to the service and mount it at `/data`. Set `EXAMMATE_DATA_FILE` to `/data/exammate.json` in the service variables. This keeps accounts and exam data across deploys and restarts.
4. Generate a public domain in the service's Networking settings and open it to sign in with the admin email and password configured in step 2.

The first start creates the administrator account and data file. If the data file already exists on the volume, its existing administrator credentials remain in effect; changing `ADMIN_EMAIL` or `ADMIN_PASSWORD` does not reset them. Use a single app instance with this JSON-file store. For multi-instance or high-availability hosting, migrate to a transactional database before scaling. GitHub Pages cannot host the Node.js login API.

## Security and testing

- Passwords use scrypt hashes. Student passwords are also saved readably in the data file so the administrator can see them, so protect that file and its backups. Sign-in locks for 15 minutes after five incorrect passwords. Session cookies are HTTP-only and same-site, and write requests verify the request origin.
- Server endpoints check the user's role on every request. Teachers are limited to their own exams and currently assigned students; students are limited to their own submissions and their assigned teacher's published exams. Correct answers reach a student only after that student's own paper has been submitted and marked.
- Student records contain only name, email, teacher assignment, password hash, and authentication state. Administrator and AI credentials belong in the host's secret settings, never in source control.

Run the integration tests with:

```sh
npm test
```

AI question generation requires an OpenAI API key; without it, the teacher sees an error and can continue editing the saved exam manually.
