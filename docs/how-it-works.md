# How Hello Bheta works (plain English)

> On this branch the Campus, Super and parent apps use the new Rust server ([OVERVIEW.md](OVERVIEW.md), [SERVER.md](SERVER.md)). This page describes the system that is **live today** (Supabase, all four apps), which the Android kiosk app still uses.

For a person who is new to the project. Words used:

- **Server:** Supabase. It holds the database, the logins and small server programs.
- **Database rules (SQL):** programs inside the database. All money decisions are made there.
- **Server function (Edge Function):** a small program the apps call over the internet.
- **LiveKit:** the service that carries the sound and video.
- **Webhook:** a message LiveKit sends our server ("someone joined", "someone left").
- **Room:** one call's private meeting place in LiveKit.

## The pieces

```mermaid
flowchart LR
  subgraph apps[Apps on phones]
    K[Kiosk app<br/>student]
    P[Parent app]
    C[Campus app<br/>recharge]
    S[Super app<br/>settings]
  end
  subgraph server[Supabase server: the only place money changes]
    F[Server functions]
    DB[(Database + rules)]
    J[Timer job every 5 s]
  end
  L[LiveKit: sound and video]
  G[Google / Apple push]

  K -->|log in, call status, end| DB
  K -->|start call, add person| F
  P -->|log in, answer| F
  P -->|home, decline, hang up| DB
  C -->|PIN login| F
  C -->|recharge by card| DB
  S -->|prices, limits, campuses| DB
  F --> DB
  J --> DB
  DB -->|ring this phone| F -->|push| G --> P
  K <-->|media| L <-->|media| P
  L -->|webhook: joined / left| F
  DB -->|close this room| F --> L
```

The important idea: **apps only show things and ask. The server decides.** An app cannot change a
balance even if someone tampers with it.

## One call, from tap to end

```mermaid
sequenceDiagram
  participant K as Kiosk
  participant Sv as Server
  participant L as LiveKit
  participant P as Parent phone

  K->>Sv: start call (contact, video or audio)
  Sv->>Sv: check student, tokens, contact, ring limit
  Sv-->>K: pass for the room
  K->>L: join room
  Sv->>P: push: "your child is calling"
  Note over P: phone rings (up to 45 s)
  P->>Sv: answer
  Sv->>L: is the kiosk really in the room?
  Sv-->>P: pass (works 15 minutes)
  P->>L: join room
  L->>Sv: webhook: parent joined
  Sv->>Sv: clock starts, minute 1 charged
  loop every 2 s
    K->>Sv: how is the call?
    Sv-->>K: time, balance, who is in
  end
  alt student presses End
    K->>Sv: end (retries until heard)
  else parent presses End
    P->>Sv: I left
  else tokens run out, or the other side is gone for 15 s
    Sv->>Sv: end the call
  end
  Sv->>L: close the room
```

## What state a call is in

```mermaid
stateDiagram-v2
  [*] --> ringing: kiosk starts
  ringing --> connected: a family member joins
  ringing --> missed: nobody answers in 45 s
  ringing --> ended: student cancels, or parent declines
  connected --> ended: End, no tokens, gone for 15 s, or logged out
  missed --> [*]
  ended --> [*]
```

## How money is taken

- 1 token = ₹1. Normal price: video 2.5 a minute, audio 2 a minute (a super user can change it).
- A minute is paid **when it starts**. 1 min 0 s = 1 minute. 1 min 1 s = 2 minutes.
- The clock starts when the family member joins. No answer = nothing taken.
- Conference: each family member has their own clock, at the normal price.

```mermaid
flowchart LR
  A[Parent joins<br/>0:00] -->|pay minute 1| B[1:00] -->|one second later<br/>pay minute 2| C[2:00] -->|pay minute 3| D[...]
```

## When the internet is bad

| Problem | What protects the student and parent |
|---|---|
| Short drop during a call | 15 seconds to come back before the server removes that person |
| Kiosk's "End" does not get through | The kiosk keeps trying until the server has it |
| Kiosk never got the call but the parent answers | The parent is refused (fix not live yet) |
| Nobody answers | Call becomes "missed" after 45 s |
| Call messages arrive late or twice | The server ignores old connections and never sends the same ring twice |

The written test report is kept outside this public repository.

## Trying it yourself

1. You need Node and Google Chrome. It was run on Linux; Windows and Mac have not been tried.
2. Run this from the project folder (about 6 minutes):

```bash
scripts/sim/run-all.sh
```

3. Read the last line. `ALL PASSED (known bugs are listed as TODO)` means nothing new broke.
   A line starting `✖` that is not marked `TODO` is something new: copy it to Claude.

This uses **fake** servers on your own computer. It never touches real students, money or phones,
so it cannot tell you that a real call sounds good. For that, follow
[phone-test-checklist.md](phone-test-checklist.md).
