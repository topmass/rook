//! Native side of check.mjs: answers one parity request per line on stdin, one JSON line each on stdout.
use std::io::BufRead;

fn main() {
    for line in std::io::stdin().lock().lines() {
        println!("{}", rook_dust_themes::parity::run(&line.unwrap()));
    }
}
