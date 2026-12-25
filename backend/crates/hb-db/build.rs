// The migrations are compiled into the program: rebuild when one is added.
fn main() {
    println!("cargo:rerun-if-changed=../../migrations");
}
