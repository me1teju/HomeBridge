# What we are doing, in pictures

## The big change

The live system runs on Supabase. This branch replaces it with our own server. **The test uses only the new side.**

```mermaid
flowchart TB
    subgraph live["LIVE today (not touched by the test)"]
      a1["Installed apps"] --> supa["Supabase<br/>database, logins, server code"]
      a1 --> lk1["LiveKit Cloud<br/>video and sound"]
    end
    subgraph new["NEW (what you are testing)"]
      a2["Parent app +<br/>student web app"] --> hb["HomeBridge server<br/>+ PostgreSQL"]
      a2 --> lk2["LiveKit on your laptop<br/>video and sound"]
    end
```

## What runs where today

```mermaid
flowchart LR
    subgraph laptop["Your laptop"]
      web["Student web app<br/>localhost:5175"]
      api["HomeBridge server<br/>:8080"]
      db[("PostgreSQL<br/>:5433")]
      lk["LiveKit<br/>:7880"]
      metro["Parent app server<br/>:8092"]
    end
    phone["Phone<br/>parent app"]
    web -->|calls, login| api
    api --> db
    lk -->|who joined| api
    metro -->|app code| phone
    phone -->|login, answer| api
    web <-->|video and sound| lk
    phone <-->|video and sound| lk
```

## One call, step by step

```mermaid
sequenceDiagram
    participant S as Student web
    participant H as HomeBridge server
    participant L as LiveKit
    participant P as Parent phone
    S->>H: Call Amma (video)
    H-->>S: Pass for the call room
    S->>L: Join the room
    P->>H: Is anyone calling me?
    H-->>P: Yes, Ravi
    P->>H: Answer
    H-->>P: Pass for the call room
    P->>L: Join the room
    L->>H: Parent joined
    Note over H: Clock starts only when both are in.<br/>2.5 tokens at the start of each video minute.
    S->>H: End the call
    H->>L: Close the room
```

With the app open, the phone asks every few seconds. Ringing a closed app also needs Firebase ([TESTING.md](TESTING.md), part 5).

## Your steps

```mermaid
flowchart TD
    a["1. Test server running<br/>(done)"] --> b["2. Firewall open<br/>(done)"]
    b --> c["3. Laptop: pair and log in<br/>at localhost:5175"]
    c --> d["4. Phone: install the APK"]
    d --> e["5. Phone: connect to :8092<br/>and log in as parent"]
    e --> f["6. Call from laptop,<br/>answer on phone"]
    f --> g{"Picture and sound<br/>on both?"}
    g -->|yes| h["Try the list in TESTING.md, part 4"]
    g -->|no| i["Tell Claude what you see"]
```

## The codes you may see

| Code | Comes from | Do you need it? |
|---|---|---|
| 8 digits, e.g. `10346357` | `node scripts/dev-test/run.mjs code` | **Yes:** type it on the student web page |
| Student ID, e.g. `MYP01260001` | `infra/.devtest/LOGINS.md` | **Yes:** student login |
| Letters and digits from **Supabase** | A Supabase sign-in | **No.** Nothing in this test asks for it: don't paste it anywhere |
