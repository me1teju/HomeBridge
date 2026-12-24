//! HomeBridge backend server. Routes and workers arrive in Phase 3.

/// Picks aws-lc-rs as the TLS crypto provider for the whole process.
///
/// `livekit-api` always switches on rustls's `ring` provider as well, and with
/// two providers compiled in, rustls panics unless one is chosen. Call this
/// before anything opens a connection.
fn install_crypto_provider() {
    // An error only means a provider is already installed.
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}

fn main() {
    install_crypto_provider();
    println!("hb-api {}: no routes yet", env!("CARGO_PKG_VERSION"));
}

#[cfg(test)]
mod tests {
    use super::*;

    // Deprecated on purpose: this is the implicit call a dependency could still
    // make, and the one that panics when no provider was installed.
    #[allow(deprecated)]
    #[test]
    fn tls_config_can_be_built_without_naming_a_provider() {
        install_crypto_provider();
        let _ = rustls::ClientConfig::builder();
    }
}
