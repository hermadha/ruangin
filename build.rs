//! Compiles translations and embeds the icon and version information in
//! Windows executables.

fn main() {
    fastframe_i18n::build::compile_catalogs("assets/i18n");

    // tdlib-rs links TDLib from LOCAL_TDLIB_PATH itself. A system OpenSSL
    // built with more libraries (Ubuntu's static libcrypto needs zstd and
    // jitterentropy) names them in RUANGIN_TDLIB_LIBS.
    println!("cargo:rerun-if-env-changed=RUANGIN_TDLIB_LIBS");
    if std::env::var_os("CARGO_FEATURE_TELEGRAM").is_some()
        && let Ok(libraries) = std::env::var("RUANGIN_TDLIB_LIBS")
    {
        for library in libraries.split_whitespace() {
            println!("cargo:rustc-link-lib={library}");
        }
    }
    // The Telegram API id and hash are baked in at build time, like the GIF key.
    println!("cargo:rerun-if-env-changed=RUANGIN_TELEGRAM_API_ID");
    println!("cargo:rerun-if-env-changed=RUANGIN_TELEGRAM_API_HASH");

    #[cfg(windows)]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rerun-if-changed=packaging/windows/ruangin.ico");
        let mut resource = winresource::WindowsResource::new();
        resource
            .set_icon("packaging/windows/ruangin.ico")
            .set("ProductName", "Ruangin Lite")
            .set("FileDescription", "Ruangin Lite");
        if let Err(error) = resource.compile() {
            println!("cargo:warning=Windows resources not embedded: {error}");
        }
    }
}
