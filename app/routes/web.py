"""Web UI Dashboard for Visual Health Verification and Live Session Demo."""

from pathlib import Path
from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse
from fastapi.templating import Jinja2Templates

router = APIRouter(tags=["Web Dashboard"])

templates_dir = Path(__file__).resolve().parent.parent / "templates"
templates = Jinja2Templates(directory=str(templates_dir))


@router.get("/", response_class=HTMLResponse, include_in_schema=False)
@router.get("/dashboard", response_class=HTMLResponse, include_in_schema=False)
async def dashboard(request: Request):
    """Serves the interactive web console for browser verification."""
    req_id = getattr(request.state, "request_id", "N/A")
    corr_id = getattr(request.state, "correlation_id", "N/A")

    return templates.TemplateResponse(
        request=request,
        name="index.html",
        context={
            "request_id": req_id,
            "correlation_id": corr_id,
        },
    )
