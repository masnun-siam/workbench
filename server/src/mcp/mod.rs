//! MCP server: tool catalog, execution, confirmation tokens and the `/mcp` transport.

pub mod catalog;
pub mod confirm;
pub mod exec;
pub mod pipeline;
pub mod server;

#[cfg(test)]
mod coverage;
#[cfg(test)]
mod tests;
