fn main() {
    let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("app.manifest");
    println!("cargo:rerun-if-changed=app.manifest");
    println!("cargo:rustc-link-arg-bin=cline-remote=/MANIFEST:EMBED");
    println!(
        "cargo:rustc-link-arg-bin=cline-remote=/MANIFESTINPUT:{}",
        manifest.display()
    );
}
