//! A running server with stand-ins for LiveKit, Firebase and the mail server.
//! The server's database connections log in as `hb_app`, as in production, so a
//! missing grant fails here.

// Shared by several test programs, none of which uses all of it.
#![allow(dead_code)]

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::extract::{Request, State};
use axum::http::header;
use axum::response::IntoResponse;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use hb_api::{AppState, Settings, SmtpSettings, app};
use livekit_api::access_token::AccessToken;
use reqwest::Method;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

pub const LIVEKIT_KEY: &str = "test-key";
pub const LIVEKIT_SECRET: &str = "test-secret-that-is-long-enough-for-hs256";
pub const WEB_ORIGIN: &str = "https://student.hellobheta.test";

/// What the server asked of the outside world.
#[derive(Clone, Default)]
pub struct Outside {
    /// LiveKit room service paths and Firebase messages.
    pub requests: Arc<Mutex<Vec<(String, Value)>>>,
    /// Emails, as received by the mail server.
    pub mail: Arc<Mutex<Vec<String>>>,
}

impl Outside {
    pub fn pushes(&self) -> Vec<Value> {
        self.requests
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.0.ends_with("messages:send"))
            .map(|r| r.1["message"].clone())
            .collect()
    }

    pub fn count(&self, path_end: &str) -> usize {
        self.requests
            .lock()
            .unwrap()
            .iter()
            .filter(|r| r.0.ends_with(path_end))
            .count()
    }

    /// The six digits in the last email.
    pub fn code(&self) -> String {
        let mail = self.mail.lock().unwrap();
        let last = mail.last().expect("an email");
        let after = last.split("Your code is ").nth(1).expect("a code");
        after.chars().take(6).collect()
    }
}

async fn outside_world(State(outside): State<Outside>, request: Request) -> impl IntoResponse {
    let path = request.uri().path().to_owned();
    let body = axum::body::to_bytes(request.into_body(), 65536)
        .await
        .unwrap();
    if path == "/token" {
        let token: &str = r#"{"access_token":"g","expires_in":3600}"#;
        return ([(header::CONTENT_TYPE, "application/json")], token);
    }
    let value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    // The kiosk is in the room, as it is long before anyone answers. This is
    // LiveKit's list with that one participant (sid "PA_k", identity "kiosk", connected).
    let reply: &str = if path.ends_with("/ListParticipants") {
        "\x0a\x0f\x0a\x04PA_k\x12\x05kiosk\x18\x02"
    } else {
        ""
    };
    outside.requests.lock().unwrap().push((path, value));
    ([(header::CONTENT_TYPE, "application/protobuf")], reply)
}

async fn mail_server(outside: Outside, listener: tokio::net::TcpListener) {
    loop {
        let (stream, _) = listener.accept().await.unwrap();
        let outside = outside.clone();
        tokio::spawn(async move {
            let (read, mut write) = stream.into_split();
            let mut lines = BufReader::new(read).lines();
            let (mut message, mut in_body) = (String::new(), false);
            write.write_all(b"220 test\r\n").await.unwrap();
            while let Ok(Some(line)) = lines.next_line().await {
                let reply: &[u8] = if in_body {
                    if line != "." {
                        message.push_str(&line);
                        message.push('\n');
                        continue;
                    }
                    in_body = false;
                    outside
                        .mail
                        .lock()
                        .unwrap()
                        .push(std::mem::take(&mut message));
                    b"250 queued\r\n"
                } else if line.starts_with("DATA") {
                    in_body = true;
                    b"354 go on\r\n"
                } else if line.starts_with("QUIT") {
                    let _ = write.write_all(b"221 bye\r\n").await;
                    break;
                } else {
                    b"250 ok\r\n"
                };
                if write.write_all(reply).await.is_err() {
                    break;
                }
            }
        });
    }
}

async fn local() -> (tokio::net::TcpListener, std::net::SocketAddr) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    (listener, address)
}

/// A throwaway Firebase service account.
fn firebase_account() -> String {
    use aws_lc_rs::encoding::{AsDer, Pkcs8V1Der};
    let key = aws_lc_rs::rsa::KeyPair::generate(aws_lc_rs::rsa::KeySize::Rsa2048).unwrap();
    let der: Pkcs8V1Der = key.as_der().unwrap();
    let body = STANDARD.encode(der.as_ref());
    let lines: Vec<&str> = body
        .as_bytes()
        .chunks(64)
        .map(|c| std::str::from_utf8(c).unwrap())
        .collect();
    let pem = format!(
        "-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n",
        lines.join("\n")
    );
    STANDARD
        .encode(json!({"project_id": "p", "client_email": "a@p", "private_key": pem}).to_string())
}

pub struct Reply {
    pub status: u16,
    pub body: Value,
}

impl Reply {
    #[track_caller]
    pub fn ok(self) -> Value {
        assert_eq!(self.status, 200, "{}", self.body);
        self.body
    }

    #[track_caller]
    pub fn refused(self, status: u16) -> String {
        assert_eq!(self.status, status, "{}", self.body);
        self.body["error"].as_str().unwrap_or_default().to_owned()
    }
}

pub struct World {
    pub url: String,
    pub http: reqwest::Client,
    pub outside: Outside,
    pub state: AppState,
    /// The database owner, for arranging and checking.
    pub db: PgPool,
}

impl World {
    pub async fn new(db: PgPool) -> World {
        World::with_connections(db, 8).await
    }

    /// `connections`: the server's database pool, as in production or smaller.
    pub async fn with_connections(db: PgPool, connections: u32) -> World {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let outside = Outside::default();
        let (listener, address) = local().await;
        let router = Router::new()
            .fallback(outside_world)
            .with_state(outside.clone());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let (mail, mail_address) = local().await;
        tokio::spawn(mail_server(outside.clone(), mail));

        let pool = PgPoolOptions::new()
            .max_connections(connections)
            .after_connect(|connection, _| {
                Box::pin(async move {
                    sqlx::query("set session authorization hb_app")
                        .execute(connection)
                        .await?;
                    Ok(())
                })
            })
            .connect_with((*db.connect_options()).clone())
            .await
            .expect("connect as hb_app");

        let settings = Settings {
            jwt_secret: vec![1; 32],
            otp_pepper: vec![2; 32],
            secretbox_key: vec![3; 32],
            zone_pin_key: "test-only-zone-pin-key-of-32-chars".to_owned(),
            livekit_url: format!("ws://{address}"),
            livekit_api_key: LIVEKIT_KEY.to_owned(),
            livekit_api_secret: LIVEKIT_SECRET.to_owned(),
            mail_from: "Hello Bheta <support@hellobheta.com>".to_owned(),
            smtp: Some(SmtpSettings::Plain {
                host: "127.0.0.1".to_owned(),
                port: mail_address.port(),
            }),
            firebase_service_account_b64: Some(firebase_account()),
            firebase_endpoint: Some(format!("http://{address}")),
            apns: None,
            cors_origins: vec![WEB_ORIGIN.to_owned()],
        };
        let state = AppState::new(settings, pool).await.expect("state");
        let (listener, address) = local().await;
        let router = app(state.clone());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });

        World {
            url: format!("http://{address}"),
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(30))
                .build()
                .unwrap(),
            outside,
            state,
            db,
        }
    }

    pub async fn send(
        &self,
        method: Method,
        path: &str,
        token: Option<&str>,
        ip: &str,
        body: Value,
    ) -> Reply {
        let mut request = self
            .http
            .request(method, format!("{}{path}", self.url))
            .header("cf-connecting-ip", ip);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        if !body.is_null() {
            request = request.json(&body);
        }
        let response = request.send().await.expect("request");
        let status = response.status().as_u16();
        let text = response.text().await.unwrap();
        let body = serde_json::from_str(&text).unwrap_or(Value::String(text));
        Reply { status, body }
    }

    pub async fn get(&self, path: &str, token: &str) -> Reply {
        self.send(Method::GET, path, Some(token), "198.51.100.1", Value::Null)
            .await
    }

    pub async fn post(&self, path: &str, token: &str, body: Value) -> Reply {
        self.send(Method::POST, path, Some(token), "198.51.100.1", body)
            .await
    }

    pub async fn public(&self, path: &str, body: Value) -> Reply {
        self.send(Method::POST, path, None, "198.51.100.1", body)
            .await
    }

    /// A webhook signed the way LiveKit signs it.
    pub async fn webhook(&self, body: &str, secret: &str) -> u16 {
        let jwt = AccessToken::with_api_key(LIVEKIT_KEY, secret)
            .with_sha256(&STANDARD.encode(Sha256::digest(body)))
            .to_jwt()
            .unwrap();
        self.http
            .post(format!("{}/v1/webhooks/livekit", self.url))
            .header("authorization", jwt)
            .body(body.to_owned())
            .send()
            .await
            .unwrap()
            .status()
            .as_u16()
    }

    // ---- the people, set up through the server itself ----

    /// A super user who has done both sign-in steps.
    pub async fn super_user(&self) -> String {
        hb_api::create_super_user(
            self.state.pool(),
            "boss@example.test",
            "Boss",
            "boss password 1",
        )
        .await
        .expect("super user");
        let login = self
            .public(
                "/v1/auth/super/login",
                json!({"email": "boss@example.test", "password": "boss password 1"}),
            )
            .await
            .ok();
        let first = login["access_token"].as_str().unwrap();
        let enrolled = self
            .post("/v1/auth/super/mfa/enroll", first, json!({}))
            .await
            .ok();
        let code = authenticator_code(enrolled["secret"].as_str().unwrap());
        let both = self
            .post("/v1/auth/super/mfa/verify", first, json!({"code": code}))
            .await
            .ok();
        both["access_token"].as_str().unwrap().to_owned()
    }

    /// Returns (campus id, campus token).
    pub async fn campus(&self, boss: &str, code: &str) -> (String, String) {
        let made = self
            .post(
                "/v1/super/zones",
                boss,
                json!({"login_id": code, "name": "Mysuru", "pin": "482913"}),
            )
            .await
            .ok();
        let login = self
            .public(
                "/v1/auth/zone/login",
                json!({"campus_id": code.to_lowercase(), "pin": "482913"}),
            )
            .await
            .ok();
        (
            made["id"].as_str().unwrap().to_owned(),
            login["access_token"].as_str().unwrap().to_owned(),
        )
    }

    /// A paired kiosk of the campus. Returns its token.
    pub async fn kiosk(&self, boss: &str, campus_id: &str) -> String {
        let kiosk = self
            .post(
                "/v1/super/kiosks",
                boss,
                json!({"name": format!("K{}", uuid::Uuid::new_v4().simple()), "location": "Hall", "operator_id": campus_id}),
            )
            .await
            .ok();
        let code = self
            .post(
                &format!("/v1/super/kiosks/{}/pairing-code", kiosk.as_str().unwrap()),
                boss,
                json!({}),
            )
            .await
            .ok();
        let tokens = self
            .public("/v1/auth/kiosk/anonymous", json!({}))
            .await
            .ok();
        let token = tokens["access_token"].as_str().unwrap().to_owned();
        let paired = self
            .post("/v1/kiosk/pair", &token, json!({"code": code}))
            .await
            .ok();
        assert_eq!(paired["ok"], true, "{paired}");
        token
    }

    /// A student with one parent contact and 100 tokens. Returns (id, roll number).
    pub async fn student(&self, campus: &str, card: &str, phone: &str) -> (String, String) {
        let added = self
            .post(
                "/v1/staff/students",
                campus,
                json!({"name": "Ravi", "card_uid": card, "parents": [{"name": "Mum", "phone": phone}]}),
            )
            .await
            .ok();
        assert_eq!(added["ok"], true, "{added}");
        let id = added["student_id"].as_str().unwrap().to_owned();
        let paid = self
            .post(
                "/v1/staff/recharges/by-card",
                campus,
                json!({"student_id": id, "card_uid": card, "amount": 100, "request_id": uuid::Uuid::new_v4()}),
            )
            .await
            .ok();
        assert_eq!(paid["ok"], true, "{paid}");
        (id, added["student_code"].as_str().unwrap().to_owned())
    }

    /// Signs a parent up with the emailed code. Returns their tokens.
    pub async fn parent(&self, phone: &str, email: &str) -> Value {
        self.public(
            "/v1/auth/parent/signup/start",
            json!({"phone": phone, "email": email}),
        )
        .await
        .ok();
        let code = self.outside.code();
        self.public(
            "/v1/auth/parent/signup/verify",
            json!({"email": email, "code": code, "phone": phone, "password": "mum password 1", "device_id": "phone-1"}),
        )
        .await
        .ok()
    }
}

/// What the authenticator app shows right now.
pub fn authenticator_code(base32: &str) -> String {
    let secret = totp_rs::Secret::try_from_base32(base32).expect("secret");
    totp_rs::Builder::new()
        .with_secret(secret)
        .build()
        .expect("totp")
        .generate_current()
        .to_string()
}

pub fn token_of(tokens: &Value) -> String {
    tokens["access_token"]
        .as_str()
        .expect("access token")
        .to_owned()
}
