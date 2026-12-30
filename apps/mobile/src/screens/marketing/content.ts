// Copy from the founder's courtisde_final_marketing.html, kept verbatim.
export const booking = [
  {
    title: "Courts", color: "#1B4332", headline: "Find your court.",
    description: "See sample openings from partner clubs and split the cost with your hitting partners.",
    rows: [["West End Tennis Club", "Outdoor clay · Court 03", "5:30 PM"], ["Riverside Racquet Club", "Indoor hard · Court 02", "6:00 PM"], ["Parkside Tennis Center", "Outdoor hard · Court 06", "7:15 PM"]],
  },
  {
    title: "Coaches", color: "#803819", headline: "Find your coach.",
    description: "Browse local coach profiles, certifications and specialties before booking a lesson.",
    rows: [["Maya Ellis", "Serve mechanics · PTR", "$85 / hr"], ["Jordan Lee", "Singles tactics · USPTA", "$95 / hr"], ["Avery Cole", "Beginner fundamentals · PTR", "$70 / hr"]],
  },
  {
    title: "Classes", color: "#303E59", headline: "Train together.",
    description: "Join with a class code, get reminders, and keep your coach’s feedback in one place.",
    rows: [["Clay Court Clinic", "Intermediate · Saturday", "6 spots"], ["First Serve", "Beginner · Sunday", "4 spots"], ["Doubles Patterns", "All levels · Tuesday", "Waitlist"]],
  },
] as const;

export const fixtures = [
  { title: "Leagues", label: "Flex league / Week 03", headline: "City Clay Singles", body: "Schedule against a league opponent when it works for both of you. Confirm the score together after the match.", note: "Next match · Saturday, 10:30 AM" },
  { title: "Gauntlet", label: "Gauntlet / Round 02", headline: "An invitation from Riley", body: "Accept a challenge, agree on a court and time, and follow your next round when the result is verified.", note: "Demo invitation · Awaiting a response" },
] as const;

export const eloHistory = [["Jun 7 · Verified singles", "+28"], ["Jun 3 · Verified singles", "−8"], ["May 30 · Verified singles", "+19"]] as const;
export const eloTrend = [1438, 1442, 1439, 1462, 1459, 1486];

export const feed = [
  ["Maya logged a practice session", "West End Tennis Club · Court 03 · Serve drill"],
  ["You beat Alex 6–4, 6–3", "Flex league week 3 · Confirmed by both players · Elo +28"],
  ["Riverside Racquet Club finished the December hours challenge", "412 court hours across 58 members"],
] as const;

export const board = [["1", "Priya S.", "9 wins"], ["2", "Marcus T.", "7 wins"], ["3", "You", "6 wins"], ["4", "Dana K.", "5 wins"]] as const;
export const wrapped = [["42", "sessions"], ["61h", "on court"], ["18", "matches"], ["31", "longest rally"]] as const;

export const metricLabels = ["Racquet speed", "Ball spin", "Hip rotation", "Knee angle"] as const;
export const units = [" mph", " rpm", "°", "°"] as const;
export const frames = ["Load", "Contact", "Follow-through"] as const;
export const strokes = [
  { name: "Serve", copy: "Drive up from the load and meet the ball at full extension.", values: [[47, 940, 31, 92], [108, 2180, 42, 118], [76, 1980, 60, 146]] },
  { name: "Forehand", copy: "Rotate through the hips and make contact out in front.", values: [[34, 680, 46, 99], [79, 2640, 57, 124], [52, 2210, 81, 148]] },
  { name: "Backhand", copy: "Keep your base stable as your shoulders turn through contact.", values: [[31, 620, 41, 96], [74, 1960, 50, 121], [48, 1720, 74, 144]] },
] as const;

export const credits = [
  ["Roger Federer, Roland Garros", "Carine06", "https://commons.wikimedia.org/wiki/File:Roger_Federer_serve_in_Roland_Garros_2012.jpg"],
  ["Rafael Nadal forehand", "Yann Caradec", "https://commons.wikimedia.org/wiki/File:Rafael_Nadal_Forehand.jpg"],
  ["Novak Djokovic backhand", "Roberto Faccenda", "https://commons.wikimedia.org/wiki/File:Nole_big_backhand_(26720348163).jpg"],
] as const;
export const licenseUrl = "https://creativecommons.org/licenses/by-sa/2.0/";

export const coachDesk = [
  { title: "Schedule", rows: [["Group clinic", "Tuesday · 5:30 PM", "6 / 8 spots"], ["Private lesson with Alex", "Wednesday · 4:00 PM", "Confirmed"]] },
  { title: "Feedback", rows: [["Serve review for Sam", "Student video · Needs feedback", "New"], ["Forehand notes for Kai", "Angle callouts and voiceover", "Draft"]] },
  { title: "Earnings", rows: [["Lesson payout", "Private lesson · Completed", "$85.00"], ["Group clinic payout", "Tuesday clinic · In progress", "$240.00"]] },
] as const;

export type Plan = {
  name: string; badge: string; price: [string, string]; per: [string, string]; fee: string;
  items: (string | { soon: string })[]; cta: string; tone: "free" | "plain" | "slam";
};
export const plans: Plan[] = [
  { name: "Qualis", badge: "Free", price: ["$0", "$0"], per: ["/ forever", "/ forever"], fee: "8% booking fee per booking, plus Stripe fees.", tone: "free", cta: "Start free",
    items: ["Book courts, lessons and classes", "Search and compare gear", "Chat with coaches you book", "Session logging", "Monthly AI swing analyses"] },
  { name: "Masters", badge: "Most popular", price: ["$9.99", "$79.99"], per: ["/ month", "/ year"], fee: "Booking fee drops to about 1–2%, plus Stripe fees.", tone: "plain", cta: "Choose Masters",
    items: ["Custom drills and workout logs", "AI playstyle analysis", "Smart gear recommendations", "Heart rate syncing", { soon: "SMS coaching and court alerts" }] },
  { name: "Grand Slam", badge: "1 month free", price: ["$19.99", "$149.99"], per: ["/ month", "/ year"], fee: "No platform fees. Only Stripe fees.", tone: "slam", cta: "Start free trial",
    items: ["Unlimited AI coaching and planning", "Deep playstyle analysis", "Priority on classes and peak-hour courts", { soon: "Video clip reviews by text message" }, { soon: "Live line calling and sleep tracking on your watch" }, { soon: "Calendar sync" }] },
];

export const coachPlans = [
  { name: "Starter Coach", price: "$0", fine: "10% commission per booking, plus Stripe fees.", items: ["Profile, classes, chat and payments", "Up to 5 video reviews a month", "Automatic lesson payouts"] },
  { name: "Tour Pro Coach", price: "$29.99", fine: "Or $299 a year. 0% commission: you keep your lesson revenue, minus Stripe fees.", items: ["Unlimited video feedback with the full HUD", "Unlimited tutorials and drill sharing", "SMS and push broadcasts", "Priority in local search"] },
] as const;

export const faq = [
  ["How does the free trial work?", "Grand Slam includes one month free. Qualis is a separate free plan with no membership charge; booking and Stripe fees still apply."],
  ["When should I cancel?", "If you don’t want to continue, cancel before the trial ends or before your next paid renewal. Check the date shown at sign-up or in your membership details."],
  ["What if I forget to cancel?", "You may be charged for the next billing period. You can still cancel to stop future renewals. Check the terms you accepted at checkout for refund eligibility."],
  ["What am I committing to?", "Qualis has no membership charge. For a paid plan, choose the monthly or annual price shown above and review the billing terms before you confirm. Court and lesson costs are separate from membership."],
  ["What features are included?", "Qualis covers bookings and monthly AI swing analyses. Masters adds drills, workout logs and gear recommendations. Grand Slam adds unlimited AI coaching, deeper playstyle analysis and priority access. Features marked Soon are not yet available."],
] as const;

export const courtMatch = {
  intro: "Find a hit with players who share your playstyle and are close to your UTR or Courtside Elo. Check the surface, conditions and available spots before you go.",
  surfaces: [["", "Any surface"], ["outdoor-hard", "Outdoor hard"], ["clay", "Clay"], ["indoor-hard", "Indoor hard"]],
  styles: [["", "Any playstyle"], ["all-court", "All-court"], ["baseliner", "Aggressive baseliner"], ["counterpuncher", "Counterpuncher"]],
  sessions: [
    { court: "Waveland Tennis Courts", surface: "outdoor-hard", style: "all-court", capacity: "2/4 Open", utr: [4, 6], elo: [1200, 1450],
      tags: ["Public park", "Outdoor hard", "Dry · nets taut"], detail: "All-court doubles · UTR 4–6 · Elo 1,200–1,450" },
    { court: "Oz Park Tennis Courts", surface: "outdoor-hard", style: "baseliner", capacity: "4/4 Full", utr: [6, 8], elo: [1450, 1700],
      tags: ["Public park", "Outdoor hard", "Dry · clear lines"], detail: "Aggressive baseliner doubles · UTR 6–8 · Elo 1,450–1,700" },
    { court: "Maggie Daley Tennis Courts", surface: "outdoor-hard", style: "counterpuncher", capacity: "1/2 Open", utr: [3, 5], elo: [1050, 1280],
      tags: ["Public park", "Outdoor hard", "Slightly damp"], detail: "Counterpuncher singles · UTR 3–5 · Elo 1,050–1,280" },
    { court: "Diversey Tennis Center", surface: "clay", style: "counterpuncher", capacity: "2/4 Open", utr: [5, 7], elo: [1300, 1550],
      tags: ["Public courts", "Clay", "Freshly brushed"], detail: "Counterpuncher doubles · UTR 5–7 · Elo 1,300–1,550" },
    { court: "McFetridge Sports Center", surface: "indoor-hard", style: "baseliner", capacity: "1/2 Open", utr: [7, 9], elo: [1550, 1800],
      tags: ["Park District", "Indoor hard", "Dry · clear lines"], detail: "Aggressive baseliner singles · UTR 7–9 · Elo 1,550–1,800" },
    { court: "Jackson Park Tennis Courts", surface: "outdoor-hard", style: "all-court", capacity: "4/4 Full", utr: [2, 4], elo: [950, 1200],
      tags: ["Public park", "Outdoor hard", "Dry · light wind"], detail: "All-court doubles · UTR 2–4 · Elo 950–1,200" },
  ],
  sampleNote: "Counts show filled spots out of the session limit. Availability and court conditions are illustrative. No court is reserved and no players are contacted.",
} as const;
