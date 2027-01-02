#![recursion_limit = "256"]

//! FitMentor API — Rust on AWS Lambda.
//!
//! Bindings:
//! - DynamoDB for application data
//! - Self-hosted llama.cpp inference service for coach chat
//!
//! The Cloudflare Pages front end stores the API-issued session JWT in an
//! HttpOnly cookie and forwards it as a Bearer token; pre-auth/server-only
//! calls use `x-api-key`.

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
