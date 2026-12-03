mod variant { include!(concat!(env!("OUT_DIR"), "/product_variant.rs")); }
pub use variant::*;
mod constants;
mod format;
pub mod i18n;
mod local_runtime;
mod product;
mod region;
mod runtime;
mod runtime_download;
mod setting;
mod theme;
mod utils;
mod window_state;

pub use constants::*;
pub use format::*;
pub use local_runtime::*;
pub use product::*;
pub use region::*;
pub use runtime::*;
pub use runtime_download::*;
pub use setting::*;
pub use theme::*;
pub use utils::*;
pub use window_state::*;

#[cfg(test)]
mod product_isolation_tests {
    use super::*;

    #[test]
    fn compiled_product_has_isolated_harness_defaults() {
        if ENTERPRISE {
            assert_eq!((PRODUCT_HOME, PRODUCT_DEV_HOME, PRODUCT_HOME_ENV),
                       (".joyhouse-workos", ".joyhouse-workos.dev", "JOYHOUSE_WORKOS_DSH_HOME"));
            assert_eq!((DSH_PORT, DSH_DEV_PORT), (3180, 3181));
            assert_eq!(PRODUCT_NAME, "Joyhouse Work OS");
            assert!(!Setting::default().cli_link_enabled);
        } else {
            assert_eq!((PRODUCT_HOME, PRODUCT_DEV_HOME, PRODUCT_HOME_ENV),
                       (".dsh", ".dsh.dev", "DSH_HOME"));
            assert_eq!((DSH_PORT, DSH_DEV_PORT), (3080, 3081));
            assert_eq!(PRODUCT_NAME, "Joyhouse Life OS");
        }
    }
}
