import os
from pathlib import Path
from typing import Dict, Optional

from dotenv import load_dotenv
from langchain_core.output_parsers import StrOutputParser
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.runnables import Runnable
from langchain_groq import ChatGroq

try:
    from prompt.prompts import FORMAT_TASK, QA_PROMPT
except ImportError:
    from backend.prompt.prompts import FORMAT_TASK, QA_PROMPT

_ENV_PATH = Path(__file__).resolve().parents[2] / ".env"
load_dotenv(_ENV_PATH)
load_dotenv()

DEFAULT_MODEL = "openai/gpt-oss-120b"


class QATool:
    """LangChain Groq chat pipelines for context-based QA and task formatting."""

    def __init__(
        self,
        model: Optional[str] = None,
        temperature: float = 0.0,
        api_key: Optional[str] = None,
    ) -> None:
        resolved_key = api_key or os.getenv("GROQ_API_KEY")
        if not resolved_key:
            raise ValueError("GROQ_API_KEY is required to initialize QATool.")

        resolved_model = model or os.getenv("GROQ_MODEL", DEFAULT_MODEL)
        self.llm = ChatGroq(
            model_name=resolved_model,
            temperature=temperature,
            groq_api_key=resolved_key,
        )
        self.qa_pipeline: Runnable = self._build_pipeline(QA_PROMPT)
        self.format_task_pipeline: Runnable = self._build_pipeline(FORMAT_TASK)

    def _build_pipeline(self, template: str) -> Runnable:
        """Create a prompt -> LLM -> string parser LCEL pipeline."""
        prompt = ChatPromptTemplate.from_template(template)
        return prompt | self.llm | StrOutputParser()

    @staticmethod
    def _require_text(value: str, field_name: str) -> str:
        """Validate that a required text argument is non-empty."""
        if not value or not value.strip():
            raise ValueError(f"{field_name} cannot be empty.")
        return value.strip()

    @classmethod
    def _build_qa_input(
        cls,
        context: str,
        question: str,
        answer: Optional[str] = None,
    ) -> Dict[str, str]:
        """Build normalized input variables for the QA pipeline."""
        return {
            "context": context.strip() if context and context.strip() else "N/A",
            "answer": answer.strip() if answer and answer.strip() else "N/A",
            "question": cls._require_text(question, "question"),
        }

    def format_task(self, task: str) -> str:
        """Rewrite a task input into a clear, actionable statement."""
        cleaned_task = self._require_text(task, "task")
        return self.format_task_pipeline.invoke({"task": cleaned_task}).strip()

    async def aformat_task(self, task: str) -> str:
        """Async version of format_task."""
        cleaned_task = self._require_text(task, "task")
        result = await self.format_task_pipeline.ainvoke({"task": cleaned_task})
        return result.strip()

    def question_answer(
        self,
        context: str,
        question: str,
        answer: Optional[str] = None,
    ) -> str:
        """Answer a question strictly from context (or ask for clarification)."""
        payload = self._build_qa_input(context=context, question=question, answer=answer)
        return self.qa_pipeline.invoke(payload).strip()

    async def aquestion_answer(
        self,
        context: str,
        question: str,
        answer: Optional[str] = None,
    ) -> str:
        """Async version of question_answer."""
        payload = self._build_qa_input(context=context, question=question, answer=answer)
        result = await self.qa_pipeline.ainvoke(payload)
        return result.strip()
