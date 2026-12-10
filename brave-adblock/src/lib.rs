use adblock::request::Request;
use adblock::Engine;
use serde::Serialize;
use std::collections::HashSet;
use wasm_bindgen::prelude::*;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NetworkCheck {
    should_block: bool,
    rewritten_url: Option<String>,
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CosmeticResources {
    hide_selectors: Vec<String>,
    procedural_actions: Vec<String>,
    exceptions: Vec<String>,
    injected_script: String,
    generichide: bool,
}

#[wasm_bindgen]
pub struct BraveAdblockEngine {
    engine: Engine,
}

#[wasm_bindgen]
impl BraveAdblockEngine {
    #[wasm_bindgen(constructor)]
    pub fn new(filter_text: &str) -> BraveAdblockEngine {
        BraveAdblockEngine {
            engine: Engine::new_with_list_text(filter_text.to_owned()),
        }
    }

    pub fn check(
        &self,
        url: &str,
        source_url: &str,
        request_type: &str,
        method: &str,
    ) -> JsValue {
        let response = match Request::new(url, source_url, request_type, method) {
            Ok(request) => {
                let result = self.engine.check_network_request(&request);
                NetworkCheck {
                    should_block: result.should_block(),
                    rewritten_url: result.rewritten_url,
                    error: None,
                }
            }
            Err(error) => NetworkCheck {
                should_block: false,
                rewritten_url: None,
                error: Some(error.to_string()),
            },
        };

        serde_wasm_bindgen::to_value(&response).unwrap_or(JsValue::NULL)
    }

    pub fn cosmetic_resources(&self, url: &str) -> JsValue {
        let resources = self.engine.url_cosmetic_resources(url);
        let mut hide_selectors: Vec<String> = resources.hide_selectors.into_iter().collect();
        let mut procedural_actions: Vec<String> = resources.procedural_actions.into_iter().collect();
        let mut exceptions: Vec<String> = resources.exceptions.into_iter().collect();

        hide_selectors.sort();
        procedural_actions.sort();
        exceptions.sort();

        let response = CosmeticResources {
            hide_selectors,
            procedural_actions,
            exceptions,
            injected_script: resources.injected_script,
            generichide: resources.generichide,
        };

        serde_wasm_bindgen::to_value(&response).unwrap_or(JsValue::NULL)
    }

    pub fn hidden_class_id_selectors(
        &self,
        classes: JsValue,
        ids: JsValue,
        exceptions: JsValue,
    ) -> JsValue {
        let classes: Vec<String> =
            serde_wasm_bindgen::from_value(classes).unwrap_or_default();
        let ids: Vec<String> =
            serde_wasm_bindgen::from_value(ids).unwrap_or_default();
        let exception_values: Vec<String> =
            serde_wasm_bindgen::from_value(exceptions).unwrap_or_default();
        let exception_set: HashSet<String> = exception_values.into_iter().collect();

        let mut selectors =
            self.engine
                .hidden_class_id_selectors(classes, ids, &exception_set);
        selectors.sort();

        serde_wasm_bindgen::to_value(&selectors).unwrap_or(JsValue::NULL)
    }
}
