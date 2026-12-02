# Brief for the board

## The idea
StudioOS (working name): a web admin panel for music schools in Malaysia. It handles students with multiple instruments (each enrolment has its own teacher, room, weekly slot, grade, fee), teachers, rooms, scheduling with clash detection, attendance, monthly or quarterly billing, registration deposits, teacher commission payroll, discounts, month-end close with an immutable archive, an activity log, and a small product shop that feeds a public website. Roles: teacher, admin, sysadmin. Built on React and Firebase (Google sign-in, Firestore).

## Who built it and where it is
- Built by one founder, with an AI coding assistant. Live now at one studio, Ark Music Studio, as the "transition phase" replacement for the previous way of working (the founder does not know exactly what that was, likely spreadsheets/messaging).
- Ark: about 50 students, 10 teachers, 4 rooms. Typical fee RM200+ per student per month (founder is unsure of the average).
- Time saved: founder guesses "a couple of hours" a month, "not much since we have very few students". Not measured.
- Validation so far: 5 Ark teachers/admins (including 2 admins, one of them the founder's boss) have seen it and call it "quite convenient". They have not fully adopted it yet. No other studio has seen it. No one has been asked to pay.

## Plan
- Target: music schools first, Malaysia, mid-size like Ark preferred.
- Price: not set. Founder wants to start free or cheap to gain trust, then expand and monetize.
- Founder's goal: RM500/month income to start (about 5-6 studios at roughly RM100/month). Time: 5-10 hours a week. Running cost about US$20/month (Claude Pro plus Firebase Blaze within the free tier).
- Longer-term vision once the user base is large: networking between studios, second-hand and new instrument marketplace, trends that help studios attract customers, learners finding what they need.

## Known constraints and open problems
- The app is single-tenant: data, invites and security rules are tied to Ark's Firebase project. Serving other studios needs separation of each studio's data.
- Student records, many of them minors, would be held for other studios (Malaysia PDPA applies).
- Ownership of the app between the founder and Ark is unsettled; nothing has been signed. Founder describes it both as theirs and as Ark's.
- Unknown: competitors, what other studios use today and pay, how many music schools exist in Malaysia, real time saved, willingness to pay.
- Currency is RM (Malaysian ringgit).
