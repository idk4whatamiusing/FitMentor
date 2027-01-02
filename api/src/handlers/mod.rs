//! HTTP handlers. Routing lives in `crate::app`.

pub mod admin;
pub mod auth_api;
pub mod coach;
pub mod community;
mod community_dynamo;
pub mod logs;
pub mod meals;
pub mod media;
pub mod milestones;
pub mod payments;
pub mod planner;
pub mod plans;
pub mod quota;
pub mod user;
pub mod user_data;
pub mod vision;
pub mod workout;
