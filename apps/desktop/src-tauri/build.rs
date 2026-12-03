fn main() {
    println!("cargo:rerun-if-env-changed=JOYHOUSE_RUNTIME_DOWNLOAD_BASE_URL");
    println!("cargo:rerun-if-env-changed=JOYHOUSE_RELEASE_REPO");
    println!("cargo:rerun-if-changed=../../../desktop.product.json");
    println!("cargo:rerun-if-changed=Info.plist");
    println!("cargo:rerun-if-changed=Entitlements.plist");
    let raw = std::fs::read_to_string("../../../desktop.product.json").expect("desktop product config");
    let p: serde_json::Value = serde_json::from_str(&raw).expect("valid product config");
    assert!(matches!(p["edition"].as_str(), Some("life" | "work")));
    let tauri: serde_json::Value = serde_json::from_str(&std::fs::read_to_string("tauri.conf.json").unwrap()).unwrap();
    assert_eq!(tauri["identifier"], p["identifier"], "Tauri and product identities must agree");
    assert_eq!(tauri["productName"], p["name"], "Tauri and product branding must agree");
    let mut code = format!("pub const ENTERPRISE: bool = {};\n", p["edition"] == "work");
    for (key, name) in [("name", "PRODUCT_NAME"), ("home", "PRODUCT_HOME"), ("devHome", "PRODUCT_DEV_HOME"), ("homeEnv", "PRODUCT_HOME_ENV"), ("releaseRepo", "PRODUCT_RELEASE_REPO")] {
        code.push_str(&format!("pub const {name}: &str = {:?};\n", p[key].as_str().expect(key)));
    }
    for (key, name) in [("port", "PRODUCT_PORT"), ("devPort", "PRODUCT_DEV_PORT")] {
        let port = p[key].as_u64().expect(key);
        assert!((1024..=65535).contains(&port));
        code.push_str(&format!("pub const {name}: u16 = {port};\n"));
    }
    std::fs::write(std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("product_variant.rs"), code).unwrap();
    tauri_build::build()
}
