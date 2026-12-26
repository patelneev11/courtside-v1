# Revamped & Minimalized Courtside

## I. Courtside for Players

### A. Tech Stack

| Area | Technology |
| --- | --- |
| Frontend | Next.js |
| Backend | Node.js |
| Error Logging | Sentry |
| Push | GitHub |
| Agent | LangChain & Anthropic API |
| Database | PostgreSQL (hosted on Supabase) |
| Authentication | Auth.js |
| Hosting | AWS |
| Geolocation | Google Maps |
| Push Notifications & Emails | Resend & OneSignal |
| SMS/MMS | Twilio |
| Payments | Stripe |
| Club APIs | PlayYourCourt, CourtReserve, PlayByPoint, Club Automation, Rec |
| Challenge | Strava |

### B. Extra Features

1. Wearable syncing to show line calling, heart rate monitoring, sleep changes, and Strava logging.
2. Text Coach from your Messages app. It can directly review clips, provide feedback, and store the data in the app simultaneously.
3. Weather and court surface alerts sent as notifications and as a text message.
4. Calendar integration to keep track of tennis lessons and court bookings.

### C. Pricing

#### 1. Qualis

- $0 a month (8% booking fee per purchase + Stripe fees).
- Basic marketplace & booking access:
  - Book courts.
  - Book lessons.
  - Join classes.
  - Search the market.
- In-app chat with booked coaches.
- Basic Strava logging.
- Locked amount of AI analyses per month.
- No access to the Messages/SMS feature.
- No access to wearable syncing.
- No access to automated agentic features:
  - Calendar integration.
  - Weather/surface alerts.
  - Custom workout logs and customized drills.

#### 2. Masters

- $9.99/mo (no extra booking fees other than minor ~1–2% + Stripe fees).
- Annual option: $79.99.
- Expanded AI & Agentic Toolkit:
  - Generate custom tennis drills.
  - Build workout logs.
  - Get AI playstyle analyses.
  - Receive smart gear recommendations.
- Access to text-based SMS coaching and weather/court surface alerts (capped monthly messages; no MMS video reviews).
- Basic wearable syncing (heart rate & Strava logging; no live line calling).
- No calendar integration.

#### 3. Grand Slam

- $19.99/mo (1 month free trial included and no platform fees — only Stripe fees).
- Annual option: $149.99.
- Full Wearable Syncing:
  - Live line calling based on phone positioning.
  - Heart rate monitoring.
  - Sleep changes.
  - Strava logging.
- Unlimited AI Coach SMS/MMS video clip reviews via Messages with automatic app storage.
- Unlimited Agentic Coaching & Planning:
  - Deep Playstyle Analysis.
  - Dynamic Workout Logs.
  - Personalized Drill Generation.
  - Gear/Racket Matching.
- Full calendar integration and priority access to coach classes and peak-hour courts.

### D. Tabs

#### 1. Home

#### 2. Book

##### Court Bookings

- Fetch live court availability through APIs from individual tennis clubs that agree to partner.
- Secure Stripe integration for online payments, with optional split payment links for doubles/hitting partners.

##### Book a Coach

- Coordinate with local coaches based on player location.
- The user can review coach profiles before purchasing a lesson.
- This is also covered in Courtside for Coaches.
- Secure Stripe integration for online payments.

##### Tournaments

- Browse and sign up for tournaments directly from USTA or held locally by the club.

##### Join a Class

- Join with a class code given by the coach.
- Includes reminders from coaches and the club.
- Feedback can be given through the Message Coach feature.
- Feedback is summarized and, if approved by the player, pinned as things to improve on.
- The coach can assign workout routines, drills, and other “homework” through this feature.

##### Gear & Racket Marketplace

- Search and compare rackets, strings, shoes, and accessories across retailers.
- AI Gear/Racket Matching tailored to the player’s swing style, skill level, injury history, and court playstyle.

#### 3. Challenge

##### Strava Challenge Syncing

- Logs court time.
- Logs distance covered.
- Logs calories burned toward weekly/monthly community milestones.

##### AI Matchmaking

- Pairs local players of similar skill levels (UTR) based on location and open court availability.

##### Local Challenge Ladders

- City and club leaderboards with verified match score reporting and ranking progression.

#### 4. AI Coach

##### In-App AI Coach Chat

- Chat with the AI Coach in the app to ask about findings and issues.

##### SMS/Messages Integration (Depends on pricing level)

- Text the AI Coach directly from your phone’s Messages app for instant advice.
- Send MMS video clips that auto-save to the app and get feedback in the Messages app.

##### Personalized Drill Generator

- AI-built on-court practice drills tailored to recent match weaknesses or coach notes.

##### Dynamic Workout Logs

- Tracks tennis-specific conditioning, footwork, and gym sessions.
- Creates 3-day, 5-day, or 7-day workout logs based on the equipment you enter.
- Send a photo of equipment or enter the name of your local gym to help determine what equipment the log can include.

#### 5. Analytics

##### Wearable Syncing & Biometrics

- Pulls live line calling from phone input and displays it on the wearable.
- Heart rate zones.
- Recovery/sleep changes.
- Strava metrics.

##### Deep Playstyle Analysis

- AI breakdown of shot patterns, serve consistency, rally length, and tactical strengths/weaknesses.
- Assigns one of the following playstyles and provides its matching traits:
  - Aggressive Baseliner
  - Defensive Baseliner
  - Counterpuncher
  - All-Court
  - Serve and Volley
  - Big Server

#### 6. Profile

##### Player Card & Skill Rating

- UTR rating.
- Dominant hand.
- Backhand style.
- Preferred court surface.
- Home location radius.

##### Virtual Tennis Bag

Informs AI gear recommendations and stringing reminders.

- Log current rackets.
- String setups.
- Stringing tensions.

##### Connected Apps & Hardware

Manage permissions for:

- Strava.
- Wearables (Apple Watch, Whoop, Oura).
- Apple/Google Calendar Sync.
- SMS/MMS alerts.

##### Membership & Billing

Manage:

- Qualis, Masters, or Grand Slam tier subscriptions.
- Free trial status.
- Saved Stripe payment methods.

### E. UI/UX

#### 1. Color Palette (Roland-Garros Inspired)

| Role | Day Session (Light Mode) | Night Session (Dark Mode) |
| --- | --- | --- |
| Background | Crisp Chalk White (`#F9F9F7`) with soft warm-gray cards (`#EFECE6`) | Midnight Court Charcoal (`#111315`) with elevated Dark Pine/Slate surfaces (`#1A1F1E`) |
| Primary Brand Color | Terracotta Clay Orange (`#C85A32`) for primary CTAs, active tabs, and highlights | Illuminated Clay Orange (`#E06D44`) for glowing active states and telemetry lines |
| Secondary Accent | Tournament Forest Green (`#1B4332`) for headers, badges, and court-grid lines | Deep Emerald (`#245943`) for subtle borders and card containers |
| Text | Deep Slate Charcoal (`#1A1A1A`) for high-contrast readability | Off-White Chalk (`#F4F4F2`) with muted cool-gray secondary labels (`#9CA3AF`) |

#### 2. Typography & Minimalist Aesthetic

- Clean, high-legibility geometric sans-serif font (e.g., Inter, Plus Jakarta Sans, or SF Pro).
- Monospace font (e.g., JetBrains Mono) strictly for live metrics, UTR ratings, heart rate, and biomechanical angles.
- Card-based modular layout with generous whitespace, rounded corners, and zero visual clutter.

#### 3. Iconography & Visual Assets

- Zero stick figures anywhere in the app (no basic line-art people in drills, onboarding, or tutorials).
- Sleek, filled athletic silhouettes used whenever human form is needed:
  - Custom playstyle badges (e.g., silhouette of a serve-and-volleyer or baseline grinder).
  - Animated top-down or isometric court silhouettes for Personalized Drill Generator diagrams.
  - Stance and contact-point reference overlays.

#### 4. “Jarvis-Like” AI Video & Biomechanical Analysis HUD

Dynamic motion-tracking overlays applied to uploaded video clips in the AI Coach & Analytics tabs:

- Fluid, glowing kinetic tracking lines (clay-orange and forest green) mapping shoulder rotation, hip turn, knee bend, and racket swing path in real time.
- Floating holographic-style callout tags displaying live joint angles, contact-point height, and racket-head speed.
- Frame-by-frame scrubber with auto-snapping markers highlighting key stroke phases (unit turn, contact, follow-through).
- Side-by-side silhouette comparison showing the player’s motion path against ideal biomechanical form.

## II. Courtside for Coaches

### A. Tech Stack Additions

| Technology | Use |
| --- | --- |
| Stripe Connect | Express/Custom accounts for split accounts and 1099 tax handling |
| Video Hosting & Transcoding | Cloudflare Stream for coach tutorials and 1-1 video feedback |
| Twilio & OneSignal | Bulk roster SMS/push broadcasts for sending out notifications |

### B. Core Features

#### 1. Personal Bio & Marketplace Profile

A LinkedIn-like profile for coaches.

- Showcase certifications (USPTA/PTR).
- Playing background.
- Hourly rates.
- Verified student reviews.

#### 2. Class Create/Manage

- Build recurring group clinics.
- Set player caps.
- Manage waitlists.
- Sync rosters.
- Prepare for tournament days.
- Manage specific payments.
- Compare and contrast students in a comparison matrix.

#### 3. Tutorials Library

- Upload and organize instructional video series and drill breakdowns for enrolled students.

#### 4. 1-1 Video Feedback Studio

- Review student-submitted clips using the Jarvis Biomechanical HUD with drawing tools, angle callouts, and voiceover notes.

#### 5. Direct Chat & Send Out Notifications

- 1-on-1 student messaging plus one-tap SMS/push broadcasts for weather cancellations or open court slots.

#### 6. Payment Hub

- Real-time earnings dashboard.
- Automated lesson payouts.
- Cancellation policy enforcement.

### C. Coach Pricing

#### 1. Starter Coach ($0/mo)

- 10% platform commission per booked lesson or class (+ standard Stripe fees).
- Full access to Personal Bio, Class Create/Manage, Chat Feature, and Payment Hub.
- Capped 1-1 Video Feedback (up to 5 reviews/mo).

#### 2. Tour Pro Coach ($29.99/mo or $299/yr)

- 0% platform commission (coaches keep 100% of lesson/class revenue minus Stripe processing fees).
- Unlimited 1-1 Video Feedback with full Jarvis biomechanical HUD tools.
- Unlimited tutorial video uploads and custom drill sharing.
- Automated SMS/push blasts and priority local search placement.

### D. Coach Tabs

#### 1. Dashboard

- Today’s lesson/class schedule (interactive if co-coached).
- Pending 1-1 video reviews.
- Quick send-notifications button.

#### 2. Schedule & Classes

- Calendar view for 1-on-1 availability.
- Class Create/Manage roster tools.

#### 3. Students & Feedback

- Student roster.
- Chat threads.
- 1-1 feedback video review queue.

#### 4. Content

- Upload and manage instructional video tutorials and drill templates.

#### 5. Earnings & Profile

- Payment Hub (Stripe Connect payouts/analytics).
- Personal Bio editor.
