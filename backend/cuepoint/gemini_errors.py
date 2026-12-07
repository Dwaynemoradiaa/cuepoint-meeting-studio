"""Classify provider errors without sending keys, transcripts or raw URLs to logs or clients."""


def rejected_key(status, detail):
    reason = str(detail).upper()
    return status == 401 or any(word in reason for word in (
        "API_KEY_INVALID", "API KEY NOT VALID", "INVALID API KEY", "API KEY EXPIRED",
        "API_KEY_EXPIRED", "REPORTED AS LEAKED", "UNREGISTERED CALLERS", "UNAUTHENTICATED",
    ))


def describe(status, detail):
    reason = str(detail).upper()
    if status == 429 or any(word in reason for word in ("RESOURCE_EXHAUSTED", "QUOTA", "RATE LIMIT")):
        return "Google’s Gemini quota was reached. Check the project quota in Google AI Studio."
    if rejected_key(status, detail):
        return "Google rejected the Gemini API key. The owner can replace GEMINI_API_KEY in Render and redeploy."
    if status == 404 or "NOT_FOUND" in reason or "MODEL" in reason and "NOT FOUND" in reason:
        return "Google could not find the requested Gemini model for this project."
    if status == 403 or "PERMISSION_DENIED" in reason or "PERMISSION DENIED" in reason:
        return "Google denied this request. Check the Gemini API permissions and model access in Google AI Studio."
    if status == 400 or "INVALID_ARGUMENT" in reason:
        return "Google rejected the Gemini request. Check the selected model and its supported features."
    return "Cuepoint lost its connection to Gemini. Try again."
