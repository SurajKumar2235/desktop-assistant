"""
FastAPI Backend for 3D AI Desktop Assistant
Handles LLM Orchestration, MCP/Tool Execution, and Configuration.
"""

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import List, Optional, Dict, Any
import uvicorn
import json
import os

try:
    from tools.qa import QATool
except ImportError:
    from backend.tools.qa import QATool


app = FastAPI(title="AI Assistant Backend", version="1.0.0")

# Enable CORS for Electron renderer
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

CONFIG_FILE = "config.json"
MCP_CONFIG_FILE = "mcp_config.json"

class ChatRequest(BaseModel):
    prompt: str
    context: Optional[str] = ""
    answer: Optional[str] = None
    stream: Optional[bool] = False
    model: Optional[str] = "default"


_qa_tools: Dict[str, QATool] = {}


def get_qa_tool(model: Optional[str] = None) -> QATool:
    """Return a cached QATool instance for the requested model."""
    resolved_model = None if not model or model == "default" else model
    cache_key = resolved_model or "__default__"
    if cache_key not in _qa_tools:
        _qa_tools[cache_key] = QATool(model=resolved_model)
    print("Tool initialized:", _qa_tools[cache_key])
    return _qa_tools[cache_key]

class ChatResponse(BaseModel):
    response: str
    status: str
    tool_calls: Optional[List[Dict[str, Any]]] = None

class SettingsUpdate(BaseModel):
    llm_provider: Optional[str] = "openai"
    model: Optional[str] = "gpt-4o"
    api_key: Optional[str] = ""
    temperature: Optional[float] = 0.7

# Sample tools registry (MCP-ready)
TOOLS = [
    {
        "name": "system_info",
        "description": "Returns current OS, CPU and memory information",
        "enabled": True
    },
    {
        "name": "web_search",
        "description": "Searches the web for latest data",
        "enabled": False
    },
    {
        "name": "file_reader",
        "description": "Reads contents of local project files",
        "enabled": True
    }
]

@app.get("/")
def read_root():
    return {"name": "AI Assistant Backend", "status": "online"}

@app.get("/api/status")
def get_status():
    return {
        "status": "active",
        "tools_active": sum(1 for t in TOOLS if t["enabled"]),
        "version": "1.0.0"
    }

@app.get("/api/tools")
def list_tools():
    return {"tools": TOOLS}

@app.post("/api/chat", response_model=ChatResponse)
async def chat_endpoint(request: ChatRequest):
    prompt = request.prompt.strip()
    if not prompt:
        raise HTTPException(status_code=400, detail="Prompt cannot be empty")

    try:
        qa = get_qa_tool(model=request.model)
    except ValueError as e:
        raise HTTPException(status_code=503, detail=str(e))

    try:
        reply = await qa.aquestion_answer(
            context=request.context or "",
            question=prompt,
            answer=request.answer,
        )
        print("QA Response:", reply)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"LLM pipeline error: {e}")

    return ChatResponse(
        response=reply,
        status="success",
        tool_calls=[{"tool": "qa", "status": "completed"}],
    )

@app.post("/api/settings")
def update_settings(settings: SettingsUpdate):
    try:
        with open(CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(settings.dict(), f, indent=2)
        return {"status": "saved"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

if __name__ == "__main__":
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
