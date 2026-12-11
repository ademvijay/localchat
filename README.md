# LocalChat

Folder layout:
    server.js  db.js  admin.js  market.js  security.js  package.json
    public/index.html  public/app.js  public/market.js     (chat site)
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

## What's new (v4)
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
