fn main() {
    println!("cargo:rerun-if-changed=cline.ico");
    winresource::WindowsResource::new()
        .set_icon("cline.ico")
        .compile()
        .expect("embed Cline Remote icon");

    let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("app.manifest");
    println!("cargo:rerun-if-changed=app.manifest");
    println!("cargo:rustc-link-arg-bin=cline-remote=/MANIFEST:EMBED");
    println!(
        "cargo:rustc-link-arg-bin=cline-remote=/MANIFESTINPUT:{}",
        manifest.display()
    );
}
