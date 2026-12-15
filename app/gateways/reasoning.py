"""Reasoning Module Gateway.

Provides a unified interface to the AI Reasoning / LLM Subsystem:
- Prompt and session history assembly (for follow-ups and multi-turn chat)
- Concise greeting handling and exact local clock / safe AST arithmetic tools
- Live LLM API calling (Gemini, OpenAI/Groq/OpenRouter, or auto-discovered local Ollama)
- Tool call identification and risk level determination
"""

from __future__ import annotations

import ast
from datetime import datetime
import math
import os
import re
import time
from typing import Any, Dict, List, Optional, Tuple

import httpx

from app.config import settings
from app.core.errors import SessionNotFoundError, UpstreamServiceError
from app.core.logging import logger
from app.repositories.session_repo import session_repository

ANSWER_PREFIX = "AI Co-Pilot Answer: "
GREETING_RESPONSE = "Hello! I'm your Academia AI Co-Pilot. How can I help you today?"

_AST_BIN_OPS = {
    ast.Add: lambda a, b: a + b,
    ast.Sub: lambda a, b: a - b,
    ast.Mult: lambda a, b: a * b,
    ast.Div: lambda a, b: a / b,
    ast.FloorDiv: lambda a, b: a // b,
    ast.Mod: lambda a, b: a % b,
    ast.Pow: lambda a, b: a**b,
}

_AST_UNARY_OPS = {
    ast.UAdd: lambda a: +a,
    ast.USub: lambda a: -a,
}

_AST_FUNCS = {
    "sqrt": math.sqrt,
    "abs": abs,
    "round": round,
}

_AST_CONSTS = {
    "pi": math.pi,
    "e": math.e,
}

_FOLLOWUP_PATTERNS = re.compile(
    r"^(?:please\s+)?(?:answer(?:\s+me|\s+this|\s+that|\s+please)?|reply|respond|continue|elaborate|go\s+ahead|pls\s+answer|please)[.!?]*$",
    re.IGNORECASE,
)

_GREETING_WORDS = {
    "hi",
    "hello",
    "hey",
    "heya",
    "hiya",
    "yo",
    "good morning",
    "good afternoon",
    "good evening",
    "greetings",
}

_DATE_TIME_EXCLUSIONS = (
    "time complexity",
    "real-time",
    "real time",
    "runtime",
    "compile time",
    "execution time",
    "part time",
    "full time",
    "timeout",
    "timeline",
    "timeframe",
)

_SCREEN_PATTERNS = (
    "my screen",
    "desktop screen",
    "on screen",
    "on my desktop",
    "seeing in my",
    "see my screen",
    "look at my screen",
)

_KNOWLEDGE_TOPICS: List[Tuple[Tuple[str, ...], str]] = [
    (
        ("gradient descent", "sgd", "stochastic gradient"),
        "Batch Gradient Descent computes gradients using the entire dataset on every step, giving smooth updates at higher memory/compute cost per step. Stochastic Gradient Descent (SGD) updates weights from a single sample (or mini-batch) per step, making updates much faster and adding gradient noise that helps escape shallow local minima.",
    ),
    (
        ("product design review", "design review", "review agenda", "sprint planning", "study plan"),
        "Here is a focused 4-step review plan: (1) Clarify goals, scope, and success metrics (5 min); (2) Walk through core user flows and architectural trade-offs (15 min); (3) Audit edge cases, error states, and accessibility/security risks (15 min); (4) Lock action items with owners and target dates (10 min).",
    ),
    (
        ("websocket", "sse", "server-sent events", "rest api"),
        "REST uses request-response HTTP calls (best for CRUD and stateless actions). SSE (Server-Sent Events) opens a unidirectional HTTP stream from server to browser—ideal for live transcripts and AI status streams with automatic reconnect. WebSockets provide full-duplex bidirectional messaging for low-latency two-way audio or chat.",
    ),
    (
        ("time complexity", "big-o", "big o", "space complexity"),
        "Big-O describes worst-case growth as input size n increases: O(1) constant lookup (hash table), O(log n) logarithmic halving (binary search), O(n) linear scan, O(n log n) comparison sorting (mergesort/timsort), and O(n^2) nested pair comparisons. Space complexity measures extra memory allocated beyond the input.",
    ),
    (
        ("binary search",),
        "Binary Search finds a target in a sorted array in O(log n) time by checking the middle element each iteration and discarding the half that cannot contain the target. Precondition: the collection must be monotonic/sorted.",
    ),
    (
        ("dynamic programming", "memoization", "tabulation"),
        "Dynamic Programming solves problems with overlapping subproblems and optimal substructure by storing subproblem results instead of recomputing them—either top-down with memoization (recursion + cache) or bottom-up with tabulation (iterative table).",
    ),
    (
        ("overfitting", "underfitting", "bias-variance"),
        "Underfitting occurs when a model is too simple to capture the signal (high bias, poor training and test error). Overfitting happens when a model memorizes training noise (high variance, low training error but high test error). Mitigate overfitting with more data, regularization (L1/L2, dropout), or cross-validation.",
    ),
    (
        ("sql", "nosql", "normalization"),
        "SQL databases store structured rows in relational tables with ACID transactions and fixed schemas (1NF/2NF/3NF normalization reduces duplication). NoSQL databases (document, key-value, wide-column, graph) trade rigid joins for horizontal scaling and flexible schemas.",
    ),
    (
        ("fastapi", "pydantic", "uvicorn"),
        "FastAPI builds async Python APIs on Starlette and Pydantic: path/query/body schemas validate and serialize automatically with OpenAPI docs, while `async def` handlers let Uvicorn serve concurrent I/O without blocking the event loop.",
    ),
    (
        ("react", "usestate", "useeffect"),
        "In React, `useState` holds component state that triggers re-renders on updates, `useEffect` synchronizes components with external systems (network, timers, DOM subscriptions) after render with an explicit dependency array, and cleanup functions prevent stale listeners.",
    ),
]


def _classify_tool_intent(
    query: str,
) -> Tuple[bool, Optional[str], str, Dict[str, Any], str]:
    """Determines whether a query maps to a workflow tool and assigns its risk level."""
    lower_q = query.lower()
    if re.search(r"\bdelete\b", lower_q):
        return (
            False,
            None,
            "A",
            {},
            "Delete actions are not supported.",
        )
    modification = re.search(
        r'\breplace\s+["“](.+?)["”]\s+with\s+["“](.+?)["”]\s+in\s+(.+?\.docx)\s*$',
        query,
        re.IGNORECASE | re.DOTALL,
    )
    if modification:
        return (
            True,
            "modify_file",
            "C",
            {
                "find_text": modification.group(1),
                "replace_text": modification.group(2),
                "path": modification.group(3).strip(),
            },
            "User requested an exact DOCX text replacement; requires explicit Risk Level C approval.",
        )
    if re.search(r"\b(?:save|write)\b.*\bnote\b", lower_q):
        explicit_content = re.search(
            r"\b(?:save|write)\s+(?:this\s+)?note\s*[:\-]\s*(.+)$",
            query,
            re.IGNORECASE | re.DOTALL,
        )
        return (
            True,
            "save_note",
            "C",
            {
                "content": explicit_content.group(1).strip() if explicit_content else "",
                "title": "",
            },
            "User requested note creation; requires explicit Risk Level C approval.",
        )
    if "export" in lower_q:
        wants_pdf = bool(re.search(r"\bpdf\b", lower_q))
        wants_transcript = bool(
            re.search(r"\b(?:transcript(?:ion)?|conversation|session|history)\b", lower_q)
        )
        export_as_docx = not wants_pdf and (
            bool(re.search(r"\b(?:docx|word(?:\s+document)?)\b", lower_q))
            or wants_transcript
            or not settings.demo_mode
        )
        title = "Session Transcription" if wants_transcript else "Assistant answer"
        return (
            True,
            "file_export",
            "C",
            {
                "format": "docx" if export_as_docx else "pdf",
                **({"title": title} if export_as_docx else {"filename": "lecture_notes.pdf"}),
            },
            "User requested a document export; live DOCX export requires explicit Risk Level C approval.",
        )
    if "explain" in lower_q or "summarize" in lower_q or "what" in lower_q:
        return (
            True,
            "context_search",
            "A",
            {"query": query, "scope": "lecture_materials"},
            "User requested an explanation, lookup, or summary; executing read-only context lookup.",
        )
    return (
        False,
        None,
        "A",
        {},
        "Direct query handled by the reasoning engine.",
    )


def _is_greeting(query: str) -> bool:
    """Returns True when the user sent a short greeting without another question."""
    lower_q = query.lower().strip()
    normalized = re.sub(r"[^\w\s]", "", lower_q).strip()
    if normalized in _GREETING_WORDS:
        return True
    words = normalized.split()
    if words and words[0] in _GREETING_WORDS and len(words) <= 4:
        question_words = {"what", "why", "when", "where", "explain", "calculate", "summarize", "who"}
        if not any(qw in words for qw in question_words):
            return True
    return False


def _format_number(value: float) -> str:
    """Formats numeric output cleanly without unnecessary trailing zeros."""
    if isinstance(value, bool):
        raise ValueError("Boolean values are not numeric results.")
    if isinstance(value, int):
        return str(value)
    if math.isfinite(value) and value.is_integer():
        return str(int(value))
    return f"{value:.6f}".rstrip("0").rstrip(".")


def _eval_ast_node(node: ast.AST) -> float:
    """Safely evaluates a bounded arithmetic AST node without using eval()."""
    if isinstance(node, ast.Expression):
        return _eval_ast_node(node.body)

    if isinstance(node, ast.Constant):
        if isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
            return node.value
        raise ValueError("Unsupported literal")

    if isinstance(node, ast.Name):
        key = node.id.lower()
        if key in _AST_CONSTS:
            return _AST_CONSTS[key]
        raise ValueError(f"Unsupported identifier: {node.id}")

    if isinstance(node, ast.UnaryOp) and type(node.op) in _AST_UNARY_OPS:
        return _AST_UNARY_OPS[type(node.op)](_eval_ast_node(node.operand))

    if isinstance(node, ast.BinOp) and type(node.op) in _AST_BIN_OPS:
        left = _eval_ast_node(node.left)
        right = _eval_ast_node(node.right)
        if abs(left) > 1e12 or abs(right) > 1e12:
            raise ValueError("Operand magnitude out of bounds")
        if isinstance(node.op, ast.Pow) and abs(right) > 100:
            raise ValueError("Exponent out of bounds")
        return _AST_BIN_OPS[type(node.op)](left, right)

    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
        fn_name = node.func.id.lower()
        if fn_name not in _AST_FUNCS or node.keywords or not (1 <= len(node.args) <= 2):
            raise ValueError("Unsupported function call")
        args = [_eval_ast_node(arg) for arg in node.args]
        return _AST_FUNCS[fn_name](*args)

    raise ValueError("Unsupported syntax in arithmetic expression")


def _try_evaluate_math(query: str) -> Optional[str]:
    """Detects and evaluates arithmetic expressions or percentage questions."""
    pct_match = re.search(
        r"(\d+(?:\.\d+)?)\s*(?:%|percent)\s+of\s+(-?\d+(?:\.\d+)?)",
        query,
        re.IGNORECASE,
    )
    if pct_match:
        pct = float(pct_match.group(1))
        base = float(pct_match.group(2))
        result = (pct / 100.0) * base
        return f"{_format_number(pct)}% of {_format_number(base)} = {_format_number(result)}."

    cleaned = query.strip()
    cleaned = re.sub(
        r"^(?:please\s+)?(?:what(?:'s|\s+is)?|calculate|compute|evaluate|solve|find)\s+",
        "",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = cleaned.rstrip("?.! ").strip()

    expr = cleaned
    expr = expr.replace("×", "*").replace("÷", "/").replace("−", "-").replace("^", "**")
    expr = re.sub(r"\bplus\b", "+", expr, flags=re.IGNORECASE)
    expr = re.sub(r"\bminus\b", "-", expr, flags=re.IGNORECASE)
    expr = re.sub(r"\b(?:times|multiplied\s+by)\b", "*", expr, flags=re.IGNORECASE)
    expr = re.sub(r"\bdivided\s+by\b", "/", expr, flags=re.IGNORECASE)

    if not re.search(r"\d", expr) or not re.search(r"(\+|-|\*|/|%|\*\*|sqrt|abs|round)", expr, re.IGNORECASE):
        return None
    if not re.fullmatch(r"[0-9+\-*/().%\s\w]+", expr):
        return None

    try:
        tree = ast.parse(expr, mode="eval")
        value = _eval_ast_node(tree)
    except ZeroDivisionError:
        return "Division by zero is undefined."
    except (SyntaxError, ValueError, TypeError, OverflowError):
        return None

    return f"{cleaned} = {_format_number(value)}."


def _format_local_clock_summary() -> Tuple[str, str, str, str]:
    """Returns formatted local date, time, tz_name, and UTC offset strings."""
    now = datetime.now().astimezone()
    date_str = now.strftime("%A, %B %d, %Y").replace(" 0", " ")
    time_str = now.strftime("%I:%M %p").lstrip("0")
    tz_offset = now.strftime("%z")
    if len(tz_offset) == 5:
        tz_offset = f"UTC{tz_offset[:3]}:{tz_offset[3:]}"
    tz_name = now.tzname() or tz_offset
    return date_str, time_str, tz_name, tz_offset


def _try_date_time_answer(query: str) -> Optional[str]:
    """Answers current date, time, day-of-week, or year questions using system local time."""
    lower_q = query.lower().strip()
    if any(excl in lower_q for excl in _DATE_TIME_EXCLUSIONS):
        return None

    asks_time_or_date = bool(
        re.search(
            r"\b(date|time|today|todays|today's|day|year|clock|timezone|utc)\b",
            lower_q,
        )
    )
    if not asks_time_or_date:
        return None

    has_intent = (
        len(lower_q.split()) <= 6
        or any(
            marker in lower_q
            for marker in ("what", "current", "now", "today", "todays", "today's", "tell me", "which")
        )
    )
    if not has_intent:
        return None

    now = datetime.now().astimezone()
    date_str, time_str, tz_name, tz_offset = _format_local_clock_summary()

    if "date" in lower_q and "time" in lower_q:
        return f"Today is {date_str}, and the local time is {time_str} ({tz_name}, {tz_offset})."
    if "time" in lower_q or "clock" in lower_q:
        return f"The current local time is {time_str} on {date_str} ({tz_name}, {tz_offset})."
    if "year" in lower_q and "date" not in lower_q:
        return f"The current year is {now.year} ({date_str})."
    if "day" in lower_q and "today" in lower_q and "date" not in lower_q:
        return f"Today is {now.strftime('%A')}, {now.strftime('%B %d, %Y').replace(' 0', ' ')}."
    return f"Today's date is {date_str} (local time: {time_str} {tz_offset})."


def _try_summarize(query: str) -> Optional[str]:
    """Extracts concise bullet points when the user supplies text to summarize."""
    lower_q = query.lower().strip()
    if not any(word in lower_q for word in ("summarize", "summary", "tl;dr", "tldr")):
        return None

    body = query.strip()
    if ":" in body:
        body = body.split(":", 1)[1].strip()
    else:
        body = re.sub(
            r"^(?:please\s+)?(?:summarize|give\s+a\s+summary\s+of|tl;dr)\s*",
            "",
            body,
            flags=re.IGNORECASE,
        ).strip()

    if len(body) < 40:
        return (
            "Please share the text or notes you want summarized, and I will extract the key points."
        )

    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", body) if len(s.strip()) > 10]
    if not sentences:
        sentences = [body[:220]]
    key_points = sentences[:3]
    formatted = " ".join(f"({idx}) {pt}" for idx, pt in enumerate(key_points, start=1))
    return f"Key takeaways ({len(key_points)} points): {formatted}"


def _find_prior_meaningful_query(previous_queries: List[str]) -> Optional[str]:
    """Finds the most recent non-trivial user query before a follow-up prompt."""
    for candidate in reversed(previous_queries):
        cleaned = (candidate or "").strip()
        if not cleaned:
            continue
        if _FOLLOWUP_PATTERNS.match(cleaned):
            continue
        if _is_greeting(cleaned):
            continue
        return cleaned
    return None


def _answer_locally_fallback(query: str) -> str:
    """Concise offline fallback when no external or local LLM API is available."""
    stripped = query.strip()
    lower_q = stripped.lower()

    if _is_greeting(stripped):
        return GREETING_RESPONSE

    if "export" in lower_q or "delete" in lower_q or "save" in lower_q:
        action = "delete" if "delete" in lower_q else ("save" if "save" in lower_q else "export")
        return (
            f"Prepared a '{action}' action for 'lecture_notes.pdf' in '~/Documents' based on '{stripped}'. "
            "Because file modifications carry Risk Level C, please approve or reject the pending action to continue."
        )

    if any(p in lower_q for p in _SCREEN_PATTERNS):
        return (
            "I cannot see your desktop screen because only text and voice transcripts are sent to this backend—no screen capture is attached."
        )

    dt_answer = _try_date_time_answer(stripped)
    if dt_answer:
        return dt_answer

    math_answer = _try_evaluate_math(stripped)
    if math_answer:
        return math_answer

    summary_answer = _try_summarize(stripped)
    if summary_answer:
        return summary_answer

    for keywords, explanation in _KNOWLEDGE_TOPICS:
        if any(kw in lower_q for kw in keywords):
            return explanation

    if settings.demo_mode:
        return (
            "Demo mode can answer only with its built-in examples. Configure a live LLM provider "
            "to answer this request."
        )
    return "The configured live AI provider could not answer this request. Check its configuration and try again."


class ReasoningGateway:
    """Gateway connecting Backend to the AI Reasoning Subsystem."""

    def __init__(self):
        self._is_active = True
        self._cached_ollama_model: Optional[str] = None
        self._ollama_checked_at: float = 0.0

    def _get_configured_api_key(self) -> Tuple[Optional[str], str]:
        """Uses only the explicitly selected provider and its configured credential."""
        if settings.demo_mode or settings.LLM_PROVIDER == "mock":
            return None, "mock"
        if settings.LLM_PROVIDER == "ollama":
            return None, "ollama"
        if settings.LLM_PROVIDER == "gemini":
            key = settings.gemini_api_key
        else:
            key = settings.openai_compatible_api_key
        if not key or not key.strip():
            raise UpstreamServiceError(
                settings.LLM_PROVIDER,
                failure_kind="missing_credentials",
            )
        return key.strip(), settings.LLM_PROVIDER

    async def _discover_ollama_model(self) -> Optional[str]:
        """Discovers an active local Ollama model via GET /api/tags with brief caching."""
        explicit_model = (os.getenv("OLLAMA_MODEL") or "").strip()
        if explicit_model:
            return explicit_model

        # Keep automated pytest concurrency suites deterministic unless probing is explicitly forced
        if os.getenv("PYTEST_CURRENT_TEST") and os.getenv("FORCE_OLLAMA_PROBE") != "1":
            return None

        now = time.monotonic()
        if now - self._ollama_checked_at < 15.0:
            return self._cached_ollama_model

        ollama_url = (os.getenv("OLLAMA_URL") or "http://127.0.0.1:11434").rstrip("/")
        discovered: Optional[str] = None
        try:
            async with httpx.AsyncClient(timeout=0.5) as client:
                res = await client.get(f"{ollama_url}/api/tags")
                res.raise_for_status()
                models = [
                    m.get("name")
                    for m in (res.json().get("models") or [])
                    if isinstance(m, dict) and m.get("name")
                ]
                for preferred in ("llama3.2:latest", "qwen2.5:3b"):
                    if preferred in models:
                        discovered = preferred
                        break
                if not discovered and models:
                    discovered = models[0]
        except Exception:
            discovered = None

        self._cached_ollama_model = discovered
        self._ollama_checked_at = now
        return discovered

    async def _get_session_history(
        self,
        session_id: str,
        current_query: str,
        context: Optional[Dict[str, Any]],
    ) -> Tuple[List[str], List[Dict[str, str]]]:
        """Collects recent user queries and user/assistant turns from context or session events."""
        if context and isinstance(context.get("previous_queries"), list):
            queries = [str(q) for q in context["previous_queries"] if q]
            turns = [{"role": "user", "content": q} for q in queries]
            return queries, turns

        try:
            events, _, _ = await session_repository.replay_events(
                session_id=session_id,
                from_seq=1,
                limit=50,
            )
        except SessionNotFoundError:
            return [], []

        queries: List[str] = []
        turns: List[Dict[str, str]] = []
        for event in events:
            if not isinstance(event.payload, dict):
                continue
            if event.event_type == "transcription_completed":
                text = event.payload.get("transcript")
                if isinstance(text, str) and text.strip():
                    cleaned = text.strip()
                    queries.append(cleaned)
                    turns.append({"role": "user", "content": cleaned})
            elif event.event_type == "reasoning_completed":
                resp = event.payload.get("response")
                if isinstance(resp, str) and resp.strip():
                    clean_resp = resp.strip()
                    if clean_resp.startswith(ANSWER_PREFIX):
                        clean_resp = clean_resp[len(ANSWER_PREFIX) :].strip()
                    turns.append({"role": "assistant", "content": clean_resp})

        # Pipeline records current turn's transcription_completed right before calling reason()
        if queries and queries[-1] == current_query.strip():
            queries.pop()
            if turns and turns[-1]["role"] == "user" and turns[-1]["content"] == current_query.strip():
                turns.pop()

        return queries, turns

    async def _call_llm_api(
        self,
        query: str,
        turns: List[Dict[str, str]],
    ) -> Optional[str]:
        """Calls the selected Gemini or OpenAI-compatible provider."""
        api_key, provider = self._get_configured_api_key()
        if provider == "mock":
            return None
        date_str, time_str, tz_name, tz_offset = _format_local_clock_summary()

        system_prompt = (
            "You are Academia AI Co-Pilot, a concise, helpful assistant. "
            f"Current local date/time is {date_str}, {time_str} ({tz_name}, {tz_offset}). "
            "Answer the user's request directly in 1-4 clear sentences. "
            "Do NOT list your capabilities unless explicitly asked what you can do. "
            "You only receive text/voice transcripts—if asked what is on the user's screen or camera, "
            "state plainly that you cannot see their desktop screen because no visual screen share is attached."
        )

        messages = [{"role": "system", "content": system_prompt}]
        messages.extend(turns[-6:])
        messages.append({"role": "user", "content": query})
        if provider == "ollama":
            model = settings.LLM_MODEL or (await self._discover_ollama_model()) or "qwen2.5:3b"
        else:
            model = settings.LLM_MODEL or (
                "gemini-2.0-flash" if provider == "gemini" else "gpt-4o-mini"
            )

        timeout_seconds = 60.0 if provider == "ollama" else 20.0
        try:
            async with httpx.AsyncClient(timeout=timeout_seconds) as client:
                if provider == "gemini":
                    history_text = "\n".join(
                        f"{turn['role'].capitalize()}: {turn['content']}" for turn in turns[-6:]
                    )
                    prompt_text = (
                        f"{system_prompt}\n\n"
                        + (f"{history_text}\n" if history_text else "")
                        + f"User: {query}"
                    )
                    response = await client.post(
                        f"https://generativelanguage.googleapis.com/v1beta/models/"
                        f"{model}:generateContent",
                        headers={"x-goog-api-key": api_key},
                        json={"contents": [{"parts": [{"text": prompt_text}]}]},
                    )
                elif provider == "ollama":
                    raw_base = (
                        settings.LLM_BASE_URL
                        or os.getenv("OLLAMA_URL")
                        or "http://127.0.0.1:11434"
                    ).rstrip("/")
                    base_url = raw_base if raw_base.endswith("/v1") else f"{raw_base}/v1"
                    response = await client.post(
                        f"{base_url}/chat/completions",
                        json={"model": model, "messages": messages, "temperature": 0.2},
                    )
                else:
                    base_url = (settings.LLM_BASE_URL or "https://api.openai.com/v1").rstrip("/")
                    response = await client.post(
                        f"{base_url}/chat/completions",
                        headers={"Authorization": f"Bearer {api_key}"},
                        json={"model": model, "messages": messages, "temperature": 0.2},
                    )
                response.raise_for_status()
        except httpx.HTTPStatusError as exc:
            logger.warning(
                "[ReasoningGateway] Configured provider request failed "
                f"(provider={provider}, status={exc.response.status_code})"
            )
            raise UpstreamServiceError(provider, exc.response.status_code) from None
        except httpx.TimeoutException:
            logger.warning(
                f"[ReasoningGateway] Configured provider request timed out (provider={provider})"
            )
            raise UpstreamServiceError(provider, failure_kind="timeout") from None
        except httpx.RequestError as exc:
            logger.warning(
                f"[ReasoningGateway] Configured provider request failed (provider={provider}, "
                f"error={type(exc).__name__})"
            )
            raise UpstreamServiceError(provider) from None

        try:
            data = response.json()
        except ValueError:
            raise UpstreamServiceError(
                provider,
                response.status_code,
                failure_kind="malformed_response",
            ) from None

        if provider == "gemini":
            candidates = data.get("candidates") if isinstance(data, dict) else None
            candidate = candidates[0] if isinstance(candidates, list) and candidates else None
            content = candidate.get("content") if isinstance(candidate, dict) else None
            parts = content.get("parts") if isinstance(content, dict) else None
            part = parts[0] if isinstance(parts, list) and parts else None
            text = part.get("text") if isinstance(part, dict) else None
        else:
            choices = data.get("choices") if isinstance(data, dict) else None
            choice = choices[0] if isinstance(choices, list) and choices else None
            message = choice.get("message") if isinstance(choice, dict) else None
            text = message.get("content") if isinstance(message, dict) else None
        if not isinstance(text, str) or not text.strip():
            raise UpstreamServiceError(
                provider,
                response.status_code,
                failure_kind="malformed_response",
            )
        return text.strip()

    async def reason(
        self,
        session_id: str,
        query: str,
        context: Optional[Dict[str, Any]] = None,
        correlation_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Processes query with AI reasoning logic, outputting response and proposed action."""
        start_time = time.perf_counter()

        requires_tool, tool_name, risk_level, parameters, thought = _classify_tool_intent(query)
        previous_queries, turns = await self._get_session_history(session_id, query, context)

        effective_query = query.strip()
        prefix_note = ""
        if _FOLLOWUP_PATTERNS.match(effective_query):
            prior = _find_prior_meaningful_query(previous_queries)
            if prior:
                effective_query = prior
                prefix_note = f"Addressing your earlier request ('{prior}'): "

        answer_body: Optional[str] = None

        # 1. Concise greeting without capability listing
        if _is_greeting(effective_query):
            answer_body = GREETING_RESPONSE
        # 2. Follow-up with no prior question
        elif _FOLLOWUP_PATTERNS.match(effective_query):
            answer_body = "What would you like me to help you with?"
        # 3. File export/save/delete actions (Risk Level C)
        elif tool_name == "file_export":
            wants_transcript = bool(
                re.search(
                    r"\b(?:transcript(?:ion)?|conversation|session|history)\b",
                    effective_query,
                    re.IGNORECASE,
                )
            )
            if parameters.get("format") == "docx" and wants_transcript and turns:
                transcript_lines = []
                for turn in turns:
                    content = (turn.get("content") or "").strip()
                    if not content:
                        continue
                    role_label = "User" if turn.get("role") == "user" else "Assistant"
                    transcript_lines.append(f"{role_label}: {content}")
                parameters["title"] = "Session Transcription"
                parameters["content"] = "\n\n".join(transcript_lines)
                answer_body = (
                    f"Prepared a DOCX export containing {len(transcript_lines)} "
                    "session transcription entries. Approve the action to save the file."
                )
            else:
                answer_body = (
                    await self._call_llm_api(effective_query, turns)
                    if not settings.demo_mode
                    else _answer_locally_fallback(effective_query)
                )
        elif tool_name == "save_note" and parameters.get("content"):
            answer_body = parameters["content"]
        else:
            # 4. Exact system clock & safe AST math before LLM to ensure zero hallucination
            dt_or_math = _try_date_time_answer(effective_query) or _try_evaluate_math(effective_query)
            if dt_or_math:
                answer_body = dt_or_math
            else:
                # 5. Live LLM API calling (Gemini/OpenAI/Groq/OpenRouter or local Ollama)
                answer_body = await self._call_llm_api(effective_query, turns)

        if not answer_body:
            if not settings.demo_mode:
                raise UpstreamServiceError(settings.LLM_PROVIDER)
            answer_body = _answer_locally_fallback(effective_query)

        if tool_name == "save_note" and not parameters.get("content"):
            parameters["content"] = answer_body.removeprefix(ANSWER_PREFIX).strip()
        if (
            tool_name == "file_export"
            and parameters.get("format") == "docx"
            and not parameters.get("content")
        ):
            parameters["content"] = answer_body.removeprefix(ANSWER_PREFIX).strip()

        if prefix_note and not answer_body.startswith(prefix_note):
            answer_body = f"{prefix_note}{answer_body}"

        if answer_body.startswith(ANSWER_PREFIX):
            response_content = answer_body
        else:
            response_content = f"{ANSWER_PREFIX}{answer_body}"

        elapsed_ms = round((time.perf_counter() - start_time) * 1000.0, 2)

        logger.info(
            f"[ReasoningGateway] Reasoning completed for session '{session_id}' "
            f"(tool={tool_name}, risk={risk_level}, latency={elapsed_ms}ms, corr={correlation_id})"
        )

        return {
            "session_id": session_id,
            "query": query,
            "response": response_content,
            "thought_process": thought,
            "requires_tool": requires_tool,
            "suggested_tool": {
                "tool_name": tool_name,
                "parameters": parameters,
                "risk_level": risk_level,
            }
            if requires_tool
            else None,
            "latency_ms": elapsed_ms,
        }

    async def health_check(self) -> Dict[str, Any]:
        """Returns the readiness status of the Reasoning Subsystem."""
        provider = settings.LLM_PROVIDER
        active_model = (
            "demo-reasoning-engine"
            if settings.demo_mode
            else settings.LLM_MODEL
            or (
                "qwen2.5:3b"
                if provider == "ollama"
                else ("gemini-2.0-flash" if provider == "gemini" else "gpt-4o-mini")
            )
        )

        return {
            "status": "healthy" if self._is_active else "unhealthy",
            "module": "reasoning",
            "ready": self._is_active,
            "model": active_model,
            "provider": "mock" if settings.demo_mode else provider,
            "temperature": 0.2,
        }


reasoning_gateway = ReasoningGateway()
