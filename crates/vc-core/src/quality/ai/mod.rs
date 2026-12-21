//! IA local: superresolución (Real-ESRGAN) e interpolación (RIFE) con
//! ncnn-Vulkan, en GPUs AMD, NVIDIA e Intel.

pub mod models;
pub mod nvidia;
pub mod pipeline;

pub use models::{
    AiTool, AiToolStatus, GpuVendor, InstallStep, ai_status, binary_path, detect_gpu_vendor,
    install_package,
};
pub use pipeline::{AiPrepass, PrepassTool, plan_prepass, plan_prepass_dims, run_prepass};
