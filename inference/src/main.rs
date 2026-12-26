#![recursion_limit = "256"]

#[tokio::main]
async fn main() {
    if let Err(error) = fitmentor_inference::run().await {
        eprintln!("inference runtime error: {error}");
        std::process::exit(1);
    }
}
