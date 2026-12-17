# LocalChat

Folder layout:
    server.js  db.js  admin.js  market.js  jobs.js  security.js  package.json
    public/index.html  public/app.js  public/market.js  public/jobs.js     (chat site)
    private/admin.html  private/admin-app.js              (admin page, served only behind login at /admin)

Environment variables (set in Render > Environment):
    DATABASE_URL    PostgreSQL connection string (Neon / Supabase / Render Postgres). Without it data is lost on restart.
    ADMIN_USER      admin username   (admin is disabled until both are set)
    ADMIN_PASS      admin password   (12+ characters or the admin page stays disabled; a random passphrase is best)
    ICE_SERVERS     optional TURN/STUN list (JSON) for calls
    RETENTION_DAYS  optional, days to keep logs, sessions, enquiries and trip requests (default 180). Orders are never purged.

    TRUST_PROXY_HOPS  how many proxies sit in front of the app (Render alone = 1, Cloudflare + Render = 2). Default: 1 on Render, 0 elsewhere.
                    Set it correctly: it decides which client address is trusted for bans and rate limits (see Security).
    ALLOWED_ORIGINS optional, extra website addresses allowed to connect, comma separated (e.g. https://www.yourdomain.com)
    MAX_CONN_PER_IP max open connections per address (default 20), MAX_USERS (default 5000), JOIN_PER_MIN per address (default 15)
    MAX_PRIVATE_CHATS  private chats one person can have open at the same time (default 5)
    RECONNECT_GRACE_SECONDS  how long a person whose connection dropped (for example a phone that switched to another app) stays in the room as "away" before they are removed (default 130)
    RESUMES_PER_IP_DAY  new resumes one network can create per day (default 3). Mobile networks share addresses: raise it if real users are refused.
    RESUME_DAYS     how long a resume stays live before it expires (default 60); JOB_DAYS for job openings (default 30)
    AUTO_APPROVE_JOBS  set to 1 to publish recruiters' job openings without your approval (resumes and recruiters always need your approval)
    ADMIN_ALLOWED_IPS  optional, comma separated addresses allowed to open /admin (leave empty to allow any). Only use it with a fixed IP, or you can lock yourself out.
    DATABASE_SSL_VERIFY  set to 1 to verify the database server's certificate (recommended on Neon / Supabase)

    UPI_ID          YOUR UPI id that buyers pay, e.g. shop@okhdfcbank   (Local Buy & Sell payments stay off until this is set)
    UPI_NAME        name shown in the UPI app (default "LocalChat")
    COMMISSION_PCT  your fee on each sale, 0-50 (default 5)
    AUTO_APPROVE_LISTINGS   set to 1 to skip manual listing approval (default: you approve every listing in /admin > Listings)
    LISTING_DAYS    days a listing stays live (default 30)

Run locally:
    npm install
    ADMIN_USER=admin ADMIN_PASS=change-me UPI_ID=you@upi npm start     (Windows PowerShell: $env:ADMIN_USER="admin"; $env:ADMIN_PASS="change-me"; $env:UPI_ID="you@upi"; npm start)
    Site: http://localhost:3000   Admin: http://localhost:3000/admin

## What's new (v6)
- **Job-match alerts.** When a job goes live (you approve it, or AUTO_APPROVE_JOBS=1) every candidate whose skills fit it is alerted: a line in the chat, the small sound and a browser notification (if switched on in Alerts), and a "Jobs that match your skills" list on the My resume tab with NEW marks and the skills that matched. When a candidate's resume is approved, the jobs that are already open and suit it are shown too (one summary alert). Candidates can switch alerts off on the resume page or the form. Alerts only reach people who are in the chat; the list is waiting for the others next time (a text message or e-mail alert needs a paid service and is not included).
- **How a match is decided:** a skill in the job title counts double, a skill in the description counts once, the role the candidate wants in the job title counts double; very common skills (communication, teamwork, English...) count half. At least 2 points are needed. The job must be in the candidate's city (or "Work from home") and of the job type they asked for. At most 10 live pop-ups per candidate per day; the list always has everything.
- **Privacy:** recruiters see only how many candidates matched a job ("3 candidates matched"), never who. Admin > Job openings shows the same count.
- **Admin page:** the header shows the build label ("v6 · Jobs alerts"), so you can tell which version is live. Each tab shows how many items wait for you, for example "Resumes (2)", highlighted in yellow.
- **Upgrade:** the app adds the new `alerts` column to an existing resumes table by itself when it starts (tested on PostgreSQL 16 with a database created by v5). Existing resumes keep working and have alerts on.

## What was new in v5
- **Phones no longer lose the chat when you open another app.** A dropped connection keeps the person in the room as "away" for a couple of minutes and the browser quietly reconnects to the same session (same private chats, missed room messages delivered). A "Reconnecting…" bar shows meanwhile. If the page itself was reloaded or the server restarted, the browser joins again by itself with the nickname it used. Closing the tab or reloading leaves immediately, so a person who really leaves is gone at once. Someone who opens the chat in a second window takes over their session and the first window is closed.
- **Login page** is compact: the Join button is on the first screen on laptops and phones. The caution banner is one line.
- **Jobs & Careers room** (button "Jobs" in the header): see below.

### Jobs & Careers (admin: Resumes, Recruiters, Job openings, Job leads)
1. **Job seekers** post a resume (name, private mobile, city, job wanted, skills, experience, education, expected salary, short summary, optional PDF up to 1 MB). It is NOT visible until you approve it in /admin > Resumes (the PDF is available there to check for phone numbers; you can reject with a reason the candidate sees). Any later edit sends it back for approval. Candidates can edit, renew (60 days), or delete it at any time.
2. **Recruiters** register with name, company and mobile. You approve them in /admin > Recruiters (call the number to verify the company). Only approved recruiters can browse resumes, filter by skill, city, experience and job type, and download the PDF.
3. **Privacy by design:** recruiters never see a mobile number or e-mail. They see "Priya N." plus the profile. To talk to a candidate they press "Ask to contact"; the candidate sees the request (company, message) and chooses Accept or Decline. Only after Accept does the request appear in /admin > Job leads with both mobile numbers, so you connect them and press Connected.
4. **Job openings:** approved recruiters post jobs (you approve each in /admin > Job openings). Everyone can browse them; a candidate with an approved resume taps "Apply with my resume" and you see the application in Job leads. Job posts that ask candidates for a fee, deposit or "registration charge" are refused automatically.
5. Safety: reports (Report button on jobs and resumes) reach /admin > Reports; recruiters are rate limited (searches, downloads, contact requests); every resume download is written to the activity log; resume PDFs containing scripts or attachments are refused (a simple check, not an antivirus).
6. Resumes and jobs expire automatically (RESUME_DAYS / JOB_DAYS). Resumes contain personal data: publish a privacy policy that says who can see it and how long you keep it, and check the data-protection rules with a lawyer.

## What was new in v4
- Private chat: the sender chooses per chat whether the other person may save files ("Let them save my files", off by default). Off = pictures are shown view-only (drawn on a canvas with the receiver's nickname across them, no download link, right-click blocked). PDFs can only be sent with saving allowed. Screenshots cannot be prevented by any website; the watermark only shows who leaked one.
- "Typing…" is shown to the other person while you type in a private chat.
- The x on a private chat ENDS it for both people; "–" only hides it. When someone leaves (or closes the site) the chat ends and a NEW request is needed after they come back.
- At most 5 private chats open per person (MAX_PRIVATE_CHATS). On a desktop the popups float over the page (they never shrink the main chat); extra ones fold into small tabs. On a phone one chat is shown at a time.
- Alerts (top right): small sound, browser notification and tab-title count for new private messages, requests and calls. Notifications show who wrote, never the message. Optional alerts for the public room too.
- Nickname: live check while typing ("User already present with this nickname", with free suggestions), minimum 3 characters, look-alikes of an online name are treated as taken.
- A caution banner on the login page and inside the chat (do not share personal details; the site is not responsible for fraud) with Safety tips.
- Fixed: anyone could force a private chat on any user without accepting (a reply was accepted without a request). Replies now only count for a real, recent request.
- Reports now include the reported private chat's last 10 messages. These are held in memory only while the chat is open and are dropped when it ends.

## What was new in v3 / v2
- People filter (top right): Male / Female / Other and an age range. It filters the People list.
- Private chat opens in its own popup window. Attach, Voice call and Video call exist only inside that window.
- Rooms: Local Buy & Sell (Marketplace), Real Estate (Properties), Travel Group (Plan a trip).
- Phone numbers, e-mail addresses and links are removed automatically from chat, listings and private messages.

## Local Buy & Sell (admin: Sellers, Listings, Orders)
1. A seller registers once (name, mobile, city, payout UPI). Mobile and UPI are visible only to you. Approve them in /admin > Sellers.
2. Approved sellers post items with up to 4 photos (resized in the browser to ~200 KB) and one video (MP4, <= 20 s, <= 5 MB). You approve each listing in /admin > Listings (Preview shows the media).
3. A buyer taps Buy, pays YOUR UPI id (QR + "Pay with UPI app" link), and enters the 12-digit UTR.
4. In /admin > Orders, check the UTR in your bank/UPI app and press "Mark paid" (the listing is marked sold). Coordinate handover, then pay the seller (amount minus your fee) and press "Settle" with the payout UTR.
Buyers and sellers get live updates in chat. Nothing here talks to a bank: payments are confirmed by you. To automate it later, add your payment gateway's webhook and set the order status from it.

## Real Estate (admin: Sellers, Listings, Enquiries)
Owners/agents register like sellers and post rent / sale / PG / plot / commercial listings with photos and a video. Visitors filter by deal, type, BHK, furnishing, city and price, save favourites, and tap "I am interested". The enquiry (with their optional mobile) goes to /admin > Enquiries next to the owner's mobile so you connect them. Phone numbers never appear in chat.

## Travel Group (admin: Trips)
Users register a trip (place, dates, people, budget, notes, optional mobile). In /admin > Trips pick a destination and press "Group all new requests for this place": every traveller is added to one group and sees your note (dates, price, how you will contact them) in "My trips" and in chat. Use "Update" to message one traveller.

## Notes
- Photos and videos are stored in the database (BYTEA). Keep an eye on your database size (Neon free tier is 0.5 GB); expired listings and abandoned uploads are deleted automatically.
- If you collect money on behalf of sellers, check the RBI payment-aggregator rules with your CA. A licensed gateway in marketplace/split mode (Razorpay Route, Cashfree, etc.) is the safer long-term route.
- Check Indian retention and privacy rules before changing RETENTION_DAYS. Trip requests and enquiries contain mobile numbers.

## Security
What is protected and how:
- **Server crash (fixed):** one malformed message from any visitor used to crash the whole server. Every socket handler now runs inside a safe wrapper, and payloads are validated.
- **Real visitor address:** X-Forwarded-For can be forged, which let people dodge bans, rate limits and the admin lockout. Only the address added by YOUR proxy is trusted (TRUST_PROXY_HOPS).
- **Cross-site attacks:** other websites cannot open a chat connection (Origin check), and cannot make your logged-in admin browser do anything (admin writes need the same origin).
- **Browser hardening:** Content-Security-Policy (no inline scripts, so injected script cannot run), clickjacking protection, nosniff, no referrer, camera/microphone limited to this site, HSTS over https.
- **Abuse limits:** per-connection event limit (floods are cut off), per-address connection and join limits, limits on reports, private chat requests, seller login, payment-reference attempts and uploads; room user-list updates are batched so nobody can trigger broadcast storms.
- **Uploads:** the seller is checked before any file data is read; files are identified by their content (not their name), served with a fixed image/video type, `nosniff` and a sandboxing CSP so an upload can never run as a page.
- **Orders and trips:** references are 12 random characters and are tied to a session only if they exist; guessing is rate limited.
- **Admin:** login needs a 12+ character password, locks an address for 15 minutes after 5 failures, responses are never cached, and the page is not indexed.
- **Nicknames:** names like Admin, Moderator and Support are reserved. Look-alikes of an online name are refused.
- **Private chats:** a chat only starts when the other person accepts a real request; either side can end it; at most 5 open per person; typing/PM/file/call events are rate limited.

Still on you:
- Use a long random ADMIN_PASS and keep UPI_ID, DATABASE_URL and the admin password out of screenshots and chats. Rotate them if they ever leak.
- Set TRUST_PROXY_HOPS to match your hosting. A wrong value either trusts forged addresses (too low) or records your proxy's address for everyone (too high).
- Turn on DATABASE_SSL_VERIFY=1 once you confirm your database still connects.
- If you use a TURN server for calls, ICE_SERVERS is sent to every visitor, so its password is visible to them. Use a TURN account with a usage cap, or time-limited credentials.
- Passwords are never used for chat users (nickname only), so anyone can take any free nickname. Keep the age gate and reporting tools active and review /admin > Reports.
- Run `npm audit` and update dependencies regularly.
