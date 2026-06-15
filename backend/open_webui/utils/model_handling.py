from __future__ import annotations


def normalize_message_handling_style(value) -> str:
    if not isinstance(value, str):
        return 'auto'

    normalized = value.strip().lower()
    if normalized in {'', 'auto', 'default'}:
        return 'auto'
    if normalized in {'generic', 'standard', 'openai', 'none'}:
        return 'generic'
    if normalized in {'ollama'}:
        return 'ollama'
    if normalized in {'llama.cpp', 'llamacpp', 'llama_cpp'}:
        return 'llama_cpp'
    if normalized in {'minimax', 'mini_max'}:
        return 'minimax'
    if normalized in {'zai', 'z.ai', 'z-ai', 'glm', 'zai_glm'}:
        return 'zai_glm'

    return 'auto'


def get_message_handling_style(
    model: dict | None,
    model_id: str | None = None,
    override: str | None = None,
) -> str:
    model = model if isinstance(model, dict) else {}

    model_info = model.get('info', {}) if isinstance(model.get('info', {}), dict) else {}
    model_info_params = model_info.get('params', {}) if isinstance(model_info.get('params', {}), dict) else {}
    model_info_meta = model_info.get('meta', {}) if isinstance(model_info.get('meta', {}), dict) else {}

    style = normalize_message_handling_style(
        override
        or model_info_params.get('message_handling_style')
        or model_info_meta.get('message_handling_style')
        or model.get('message_handling_style')
    )
    if style != 'auto':
        return style

    provider = (model.get('provider') or '').lower()
    normalized_model_id = (model_id or model.get('id') or model.get('name') or '').lower()
    upstream_owned_by = (model.get('openai', {}).get('owned_by') or '').lower()
    upstream_model_id = (model.get('openai', {}).get('id') or '').lower()
    upstream_root = (model.get('openai', {}).get('root') or '').lower()

    if provider == 'ollama':
        return 'ollama'
    if provider == 'llama.cpp':
        return 'llama_cpp'
    if any('minimax' in value for value in (normalized_model_id, upstream_model_id, upstream_root)):
        return 'minimax'
    if (
        normalized_model_id.startswith('z.ai.glm')
        or normalized_model_id.startswith('glm-')
        or '.glm-' in normalized_model_id
        or upstream_owned_by == 'z-ai'
    ):
        return 'zai_glm'

    return 'generic'
