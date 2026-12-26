//! The code email really leaves over SMTP, checked with a stand-in mail server.

use hb_auth::mail::{self, Mailer};
use hb_auth::otp::Purpose;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

/// Speaks just enough SMTP to accept one message, and returns what it was sent.
async fn mail_server(listener: TcpListener) -> String {
    let (stream, _) = listener.accept().await.unwrap();
    let (read, mut write) = stream.into_split();
    let mut lines = BufReader::new(read).lines();
    let mut received = String::new();
    let mut in_body = false;
    write.write_all(b"220 test\r\n").await.unwrap();
    while let Some(line) = lines.next_line().await.unwrap() {
        received.push_str(&line);
        received.push('\n');
        let reply: &[u8] = if in_body {
            if line != "." {
                continue;
            }
            in_body = false;
            b"250 queued\r\n"
        } else if line.starts_with("DATA") {
            in_body = true;
            b"354 go on\r\n"
        } else if line.starts_with("QUIT") {
            write.write_all(b"221 bye\r\n").await.unwrap();
            break;
        } else {
            b"250 ok\r\n"
        };
        write.write_all(reply).await.unwrap();
        if reply == b"250 queued\r\n" {
            break;
        }
    }
    received
}

#[tokio::test]
async fn a_code_email_is_delivered_to_the_mail_server() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(mail_server(listener));

    let message = mail::code_email(
        "Hello Bheta <support@hellobheta.com>",
        "mum@example.test",
        Purpose::Reset,
        "482913",
    )
    .unwrap();
    Mailer::unencrypted("127.0.0.1", port)
        .send(message)
        .await
        .expect("send");

    let received = server.await.unwrap();
    assert!(
        received.contains("RCPT TO:<mum@example.test>"),
        "{received}"
    );
    assert!(received.contains("482913"), "{received}");
}
