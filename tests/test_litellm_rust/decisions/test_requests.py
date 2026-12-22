from typing import Final

import pytest

from litellm.types.decisions import DecisionsResponse, OpenAIDecisionResponse
from tests.test_litellm_rust.decisions.data import CALLS, Format, call
from tests.test_litellm_rust.support.recording_server import RecordingServer
from tests.test_litellm_rust.support.routing import assert_served_natively

pytestmark = pytest.mark.requires_rust_extension

_MINTING_PROVIDERS: Final = {"openai": "azure", "system_one": "azure_ai"}
_PATHS: Final = {"openai": "/v1/decisions", "system_one": "/v1/systemone"}


@pytest.mark.asyncio
@pytest.mark.parametrize("asynchronous", (False, True), ids=("sync", "async"))
async def test_a_call_reaches_the_provider_and_comes_back_in_the_callers_format(
    server: RecordingServer, request_format: Format, asynchronous: bool
) -> None:
    reply: Final = await call(
        server, request_format, asynchronous=asynchronous, extra_headers={"x-trace": "7"}, metadata={"team": "t"}
    )

    [sent] = server.requests
    assert sent.path == _PATHS[request_format]
    assert sent.headers["authorization"] == "Bearer test-key"
    assert sent.headers["x-trace"] == "7"
    assert sent.body == {**CALLS[request_format], "model": "judge"}
    match reply:
        case OpenAIDecisionResponse():
            assert request_format == "openai"
            assert reply.answers[0].probability == 0.75
        case DecisionsResponse():
            assert request_format == "system_one"
            assert reply.answers["is_it"].noul == 0.75
        case _:
            pytest.fail(f"unexpected reply {reply!r}")
    assert_served_natively(server, reply)


@pytest.mark.asyncio
async def test_a_call_with_no_key_reads_it_where_python_does(
    server: RecordingServer, request_format: Format, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "from-the-environment")
    monkeypatch.setenv("TYPESAFE_API_KEY", "from-the-environment")

    _ = await call(server, request_format, asynchronous=True, api_key=None)

    assert server.requests[0].headers["authorization"] == "Bearer from-the-environment"


@pytest.mark.asyncio
@pytest.mark.parametrize("asynchronous", (False, True), ids=("sync", "async"))
async def test_a_key_python_mints_is_the_one_that_is_sent(
    server: RecordingServer, request_format: Format, asynchronous: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("AZURE_AI_API_KEY", raising=False)
    monkeypatch.delenv("AZURE_API_KEY", raising=False)

    reply: Final = await call(
        server,
        request_format,
        asynchronous=asynchronous,
        model=f"{_MINTING_PROVIDERS[request_format]}/judge",
        api_key=None,
        azure_ad_token_provider=lambda: "minted-by-python",
    )

    assert server.requests[0].headers["authorization"] == "Bearer minted-by-python"
    assert_served_natively(server, reply)
