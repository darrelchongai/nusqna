# MTM5005 Lecture Q&A

Live question board for **MTM5005 Intermodal Freight Transport and Logistics** (NUS, Industrial Systems Engineering and Management, College of Design and Engineering, 4 units, Semester 2; [NUSMods page](https://nusmods.com/courses/MTM5005/intermodal-freight-transport-and-logistics)).

Students join with a QR code or a 5-letter code, post questions and upvote each other's. The lecturer sees them live, sorted by votes, and marks them answered.

**Live site:** https://nusqna-dc-701e.vercel.app

## Using it in a lecture
1. Open the live site, click **Access** under "Lecturer: Manage the app", enter the lecturer passcode, then open a module (or press **Start a new module** the first time). Students only see the join box on the home page and can't reach any lecturer controls.
2. Show the lecturer page on the projector. It displays a QR code, the join link and a 5-letter code.
3. Students scan the QR code (or enter the code), type questions, and tap ▲ to upvote.
4. Answer questions, mark them answered, delete them, or open and close posting from the lecturer page.

Keep the lecturer page's address private: it contains the lecturer key. "Resume last session" on the home page brings it back on the same browser.

## One code for the whole module
A session is a **module**: it keeps one code and one QR for as many weekly lectures as you like (no limit). Print or project the same QR every week.
- Each lecture is a **week**. The lecturer presses **Start Week N** on the session page; new questions then go under that week. Earlier weeks stay.
- **Posting only during the lecture.** Each week has a schedule (start date and time, length; default 180 minutes, Singapore time). Students can post, edit and follow up from 30 minutes before the start until 30 minutes after the end. Reading, voting, Noted and withdrawing always work. **Start Week N** asks for the date and time (next week defaults to the same day and time); **Set / change schedule** edits the current week. **Open now** and **Close now** override the schedule for the current week, and **Follow the schedule** goes back to it. A week with no schedule (including modules made before this feature) accepts questions at any time. The server enforces the window, not just the page.
- Students who scan the same QR see this week's questions, plus an **Earlier weeks** section (searchable, includes the lecturer's answers). They can still upvote and tick Noted there.
- **Follow up**: on any question, from this week or an earlier one, a student taps "Follow up" to post a new question that points back to it. The new question shows what it refers to (tap to jump there), and the original shows how many follow-ups it has. This is how to clarify a question after its 15-minute edit window has closed.
- To run a different module or class, sign in at `/lecturer` and press **Start a new module (new code and QR)**. Your modules are listed there with their code, number of weeks and questions, and an Open button. The session page also has **Copy link** and **Download QR**.

## What students and the lecturer can do
**Students** (home page, join with the session code):
- Post a question (their name as registered with the school is required and is remembered on the device), upvote others' questions, and see the lecturer's written answers. Posting is open only during the lecture window (see above); reading and voting always work.
- Edit or withdraw their own question for 15 minutes after posting, as long as it is not answered yet. After that it is locked automatically. Withdrawing hides it; the text stays in the database.
- Tick **Noted** on an answer to show they have read it, and mark their own question **Asked in class** (hand-up icon).
- Questions with vulgar, hateful or threatening language are held for the lecturer's review. Only the author sees a held question, marked "Waiting for lecturer review".

**Lecturer** (sign in at `/lecturer` with the passcode):
- Start a session, show the QR code and code, write or edit answers, mark a question "Answered in Class", and confirm a student's ✋ with your ✓. Questions lock for students 15 minutes after they are posted (a 🔒 Locked badge shows on your page); there is no button for this, the server does it.
- Approve or reject held questions in the review queue. Rejected questions are kept, never shown to students.
- Delete a question (needs the passcode again, plus a confirmation), and browse session history grouped by the day students posted.
- **Download Excel** (session page, or **Excel** next to each module on `/lecturer`): one workbook with a Questions sheet (every week, with names, posted times, answers, votes, Noted counts, asked-in-class flags, edits, follow-ups and held/rejected/withdrawn status) and a Summary sheet with per-week counts. It is built in the browser with SheetJS from cdnjs (`public/export.js`), and falls back to a CSV file if the library cannot load. The data comes from `GET /api/sessions/:code/export`, which needs the module's lecturer key.
- The Excel file also has a **Participation** sheet, one row per student: published questions (in total and per week), asked in class, confirmed by you, answered by you, votes received, and a count of held, rejected or withdrawn questions that are not counted. Names are matched ignoring capital letters and extra spaces; "Tan Wei Ming" and "Wei Ming Tan" would still be two rows.
- **Projector view** (button on the session page, `/present`): large-text view of the top unanswered questions of the current week with votes, the QR code, the code and whether posting is open. Student names are never shown. **Full screen** hides the buttons until you move the mouse.
- **Backup** (`/lecturer`, after signing in): **Download backup of all modules** saves one JSON file with every module, week, question, answer, vote and Noted tick, without lecturer keys. The page remembers when you last made one on that device and turns red after a week. Restoring from the file is not built in; ask for it if you ever need it.
- **Short link:** share `https://nusqna.vercel.app` (the lecturer page and projector view show it in the QR and join link).
- Delete a whole module from the **Delete** button on the `/lecturer` page. It asks you to type the module's code, then removes every week, question, answer and vote permanently.

**Appearance:** every page has an Auto/Light/Dark toggle and a Colours picker (Sunset, Ocean, Forest, Violet, Rose), remembered per device.

**Language screen:** `lib/moderation.js` is a basic word and phrase check. It will miss things, so the lecturer can still reject or hide questions. It can be replaced by a smarter check later.

## How it works
- `public/` holds the pages: home (`index.html`, with the banner photo `hero.jpg`), student `ask.html`, lecturer sign-in and module list `lecturer.html`, and the lecturer's session page `host.html`.
- `lib/handler.js` is the API. Pages check for changes every 2 seconds; the server answers with just a version number when nothing changed.
- `lib/store-upstash.js` stores data in Redis. `lib/store-file.js` stores it in `data.json` for local use.
- `api/index.js` is the Vercel function. `vercel.json` rewrites `/api/*` to it.
- Nothing is deleted automatically. See "Data retention" below.

## Run on your computer
Needs Node.js 18 or newer, and no `npm install`.
```
node server.js
```
Open http://localhost:3000/lecturer as the lecturer. With no `LECTURER_PASSCODE` set, local sign-in is open, so set one first (`$env:LECTURER_PASSCODE='your-passcode'` in PowerShell) if others share your network. Students must be on the same Wi-Fi, using the address the terminal prints. Questions are saved in `data.json`. If the Redis variables below are set, it uses Redis instead.

## Deployment (Vercel + Upstash Redis)
- Project `nusqna` on Vercel, with an Upstash Redis database connected through the Vercel Marketplace (free plan, Singapore).
- The app reads `KV_REST_API_URL` and `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`).
- Lecturer sign-in needs the environment variable `LECTURER_PASSCODE` (Vercel project, Settings, Environment Variables, tick Sensitive). Without it, starting a session is refused on Vercel. Changing it needs a redeploy, and the passcode is never stored in the code. Sign-in allows one attempt every 2 seconds per IP address, and signing in gives a 30-minute token for starting sessions. The lecturer page of a running session is protected by its own private key in the address.
- To redeploy with the CLI: `npm i -g vercel`, `vercel login`, `vercel link --project nusqna --scope dc-701e`, then `vercel deploy --prod --yes`. A GitHub push does not deploy by itself.
- `public/qrcode.js` is only used locally. On Vercel the lecturer page loads the same library (qrcode-generator 2.0.4, MIT) from jsDelivr.

## Data retention
- Sessions, questions and votes are kept for at least a year. Nothing in Redis has an expiry, so nothing disappears on its own. (The 5-second "one question at a time" cooldown marker is the only key that expires, and it isn't stored data.)
- Deleting needs approval:
  - The lecturer's **Delete** button asks "Permanently delete this question and its votes?" first, and the server refuses any delete request that doesn't carry `?confirm=delete`.
  - A whole module can be deleted only by the signed-in lecturer, who must type its code to confirm (the server also needs the passcode token, the module's key and `?confirm=delete`). Nothing else deletes sessions. To clear out old ones in bulk, run `node scripts/purge-old.js` in a terminal. It lists sessions older than 365 days (never fewer) and deletes them only if you type `DELETE`. To purge the live database, first set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` from the Upstash console in that terminal.
- Sessions created before this change (test data) still carry the old 7-day expiry.
- The free Upstash plan holds 250 MB. Text questions use very little, but check usage in Upstash from time to time.

## Database use (Upstash free plan: 500,000 commands a month)
Measured with a stand-in database on a 100-student test (everyone asks a question, votes and ticks Noted): about 8,400 commands after the fix, against about 224,000 before it. Sessions created before the fix keep their old layout and still cost more. Reading a whole session costs 5 commands however many questions it has, because all votes of a session sit in one set. Pages poll every 2 seconds, but the server only re-reads the database when something has changed. On Vercel several servers can share the work, so real use can be somewhat higher. Check usage in Upstash after the first big lecture.

## Limits to know
- The free Upstash plan allows 500,000 commands a month. Each open page makes a request every 2 seconds, so check usage after the first large lecture. A longer polling interval (`everyMs` in `public/poll.js`) cuts usage.
- One question per student every 5 seconds, up to 250 characters, and a name as registered with the school is required (remembered on the device). Anyone with the code can join, and there are no student accounts.
