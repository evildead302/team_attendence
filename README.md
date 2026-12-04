# Team Attendance

Team attendance app: Present / Absent / Overtime, day and night shift.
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
7. On the phone, open the site in Chrome. The install window opens on the first tap.

## Updating from an earlier version
Upload all files over the old ones and let Vercel redeploy. **Test entries and imported names
from earlier versions are erased** (in cloud and on the phone). Logins stay.

## Database
- `ta_users`: id, email, password_hash, name, sap_id, token_version, data_epoch, failed_logins, locked_until, created_at
- `ta_attendance`: id, user_id, att_date, sap_id, name, craft, location, shift, status, ot_hours, emp_left, updated_at, deleted, seq

## Notes
- There is no employee table. The phone builds the employee list from attendance.
  A new employee stays on that phone only until first marked.
- Only the last 45 days are downloaded from cloud. Older data stays in the cloud.
- People not marked for more than 15 days are in a closed list on the Mark screen.
- The app updates itself when files on the server change. No button needed.
- Craft and location are read from your data; ones added in Settings stay on the phone until used.
- People marked "Left" never show on the Mark screen. Their old entries stay in Edit and Reports.
- No "forgot password" or email verification (no Gmail yet).
- 10 wrong passwords lock the account for 15 minutes.
- Night shift entries are dated on the day the shift starts.
- "Latest record wins" uses each phone's clock, so keep phone time automatic.
- PDF export supports English (Latin) letters only. Excel supports any language.
- If you change app files later, they load on the next online open.
