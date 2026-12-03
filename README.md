# Team Attendance

Supervisor attendance app: Present / Absent / Overtime, day and night shift.
Phone storage with cloud sync. Vercel + Neon.

## Setup
1. Create a **new** GitHub repository and upload all files, keeping the `api` folder.
2. In Neon, create a database and copy its connection string.
3. In Vercel, import the repository (framework preset: **Other**, no build command).
4. Add environment variables in Vercel:
   - `DATABASE_URL` - the Neon connection string
   - `JWT_SECRET` - a long random text, at least 16 characters (32 or more is better)
5. Deploy. Tables are created automatically on first use.
6. Open the site, create your account, then add `ALLOW_REGISTRATION` = `false`
   in Vercel and redeploy, so nobody else can register.
7. On the phone, open the site in Chrome and choose "Add to Home screen".

## Notes
- No "forgot password" or email verification (no Gmail yet).
- 10 wrong passwords lock the account for 15 minutes.
- Night shift entries are dated on the day the shift starts.
- "Latest record wins" uses each phone's clock, so keep phone time automatic.
- PDF export supports English (Latin) letters only. Excel supports any language.
- If you change app files later, they load on the next online open.
