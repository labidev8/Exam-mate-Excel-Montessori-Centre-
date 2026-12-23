# ExamMate

ExamMate is a phone-friendly exam assistant for Ghanaian basic schools. It has separate teacher and student areas, account approval, objective and written questions, one-time exam submissions, instant objective marking, Word exports, CSV scores, an optional OpenAI question drafter, and SMTP notifications.

## Requirements

- Python 3.10 or newer
- pip
- An SMTP account for approval and reset emails
- An OpenAI API key only if AI question drafting is needed

## Setup

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

Set environment variables before starting the app. Do not put credentials in source files:

```bash
export SECRET_KEY="$(python -c 'import secrets; print(secrets.token_hex(32))')"
export ADMIN_NAME="School Teacher"
export ADMIN_EMAIL="teacher@example.com"
export ADMIN_PASSWORD="use-a-long-unique-password"

# SMTP settings are used for account approvals and password resets.
export SMTP_HOST="smtp.example.com"
export SMTP_PORT="587"
export SMTP_USERNAME="mailer@example.com"
export SMTP_PASSWORD="your-smtp-password"
export SMTP_FROM="ExamMate <mailer@example.com>"

# Optional: AI question drafting
export OPENAI_API_KEY="your-openai-api-key"
export OPENAI_MODEL="gpt-4o-mini"

python app.py
```

Open <http://127.0.0.1:5000>. Teacher sign-in is at `/admin/login`; student account requests and sign-in are at `/register` and `/login`. The first run creates the teacher account from `ADMIN_NAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`. Existing accounts are not overwritten on later runs.

For production, use a production WSGI server, HTTPS, a strong persistent `SECRET_KEY`, and set `COOKIE_SECURE=true`. The SQLite file defaults to `exammate.sqlite3` in the project directory; set `DATABASE_PATH` to choose another location.

If SMTP is unavailable, approvals still take effect and the teacher dashboard reports the email failure. Password reset still changes the password and shows the temporary password to the teacher if email delivery fails. AI question drafting remains disabled unless `OPENAI_API_KEY` is configured.

## Deploy to Render

GitHub Pages cannot run this Flask application; the Jekyll workflow has been removed. To deploy the working app, create a Render Blueprint from this repository using `render.yaml`. Render will ask you to set `ADMIN_NAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`; choose a strong, unique teacher password. The Blueprint generates `SECRET_KEY` and configures a persistent disk for the SQLite database. The persistent disk requires a paid Render web service.

After deployment, use the app URL provided by Render. Add the `SMTP_*` environment variables in Render if you want approval and password-reset emails.

## Tests

```bash
python -m unittest -v
```

The tests use a temporary SQLite database and do not send email or make AI API calls.