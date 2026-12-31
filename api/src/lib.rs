#![recursion_limit = "256"]

//! FitMentor API — Rust on AWS Lambda.
//!
//! Bindings:
//! - DynamoDB for application data
//! - Self-hosted llama.cpp inference service for coach chat
//!
//! The Cloudflare Pages front end authenticates users and calls this API
//! server-to-server with `x-api-key` + `x-user-id`.

pub mod app;
pub mod auth;
pub mod config;
pub mod db;
pub mod dynamo;
pub mod dynamo_coach;
pub mod dynamo_logs;
pub mod dynamo_user;
pub mod error;
pub mod handlers;
pub mod media;
pub mod memory;
pub mod milestones;
pub mod models;
pub mod pdf_text;
pub mod templates;
