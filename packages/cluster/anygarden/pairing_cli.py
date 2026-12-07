"""``anygarden pairing`` — approve LAN machine pairing from a terminal (#1081).

For admins who reach the server over SSH only. Pending requests live in the
running server's memory, so these commands call its REST API with a
personal API key that has the ``admin`` scope, exactly like the web UI.
"""

from __future__ import annotations

import re
from typing import Any, Self

import click

DEFAULT_SERVER = "http://127.0.0.1:8000"
BASE = "/api/v1/machine-pairing"
_CODE = re.compile(r"\d{3}\s?\d{3}")


def _client(server: str, api_key: str):
    import httpx

    return httpx.Client(
        base_url=server.rstrip("/"),
        headers={"Authorization": f"Bearer {api_key}"},
        timeout=10,
    )


class _Api:
    def __init__(self, server: str, api_key: str) -> None:
        self.server = server
        self._http = _client(server, api_key)

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc: object) -> None:
        self._http.close()

    def call(self, method: str, path: str, json: Any = None) -> Any:
        import httpx

        try:
            resp = self._http.request(method, f"{BASE}{path}", json=json)
        except httpx.HTTPError as exc:
            raise click.ClickException(
                f"Could not reach the server at {self.server} ({exc}). "
                "Is it running? Point to it with --server or ANYGARDEN_SERVER."
            ) from exc
        if resp.status_code == 401:
            raise click.ClickException("The server did not accept this API key.")
        if resp.status_code == 403:
            raise click.ClickException(
                "This API key needs the admin scope. Create an admin-scope key "
                "in the web UI under API keys, as an admin."
            )
        if resp.status_code >= 400:
            try:
                body = resp.json()
            except ValueError:
                body = {}
            message = body.get("message") if isinstance(body, dict) else None
            raise click.ClickException(message or f"The server answered {resp.status_code}.")
        return resp.json() if resp.content else None


def _api_options(func):
    func = click.option(
        "--api-key",
        envvar="ANYGARDEN_API_KEY",
        required=True,
        help="Personal API key with the admin scope (or ANYGARDEN_API_KEY)",
    )(func)
    return click.option(
        "--server",
        envvar="ANYGARDEN_SERVER",
        default=DEFAULT_SERVER,
        show_default=True,
        help="Server URL (or ANYGARDEN_SERVER)",
    )(func)


def _code(text: str) -> str:
    return f"{text[:3]} {text[3:]}"


def _describe(item: dict) -> str:
    return f"{item['name']} ({item['hostname'] or '-'}, {item['client_ip']}) · code {_code(item['code'])}"


def _resolve(api: _Api, target: str) -> dict:
    """The pending request named by a code (``482913`` / ``482 913``) or an ID."""
    pending = api.call("GET", "/pending") or []
    if _CODE.fullmatch(target.strip()):
        digits = target.replace(" ", "")
        matches = [p for p in pending if p["code"] == digits]
        if len(matches) > 1:
            raise click.ClickException("Several requests show this code; use the request ID.")
    else:
        matches = [p for p in pending if p["id"] == target.strip()]
    if not matches:
        raise click.ClickException(
            f"No waiting request matches {target}. Run `anygarden pairing list`."
        )
    return matches[0]


def _print_settings(settings: dict) -> None:
    if not settings["enabled"]:
        click.echo("Pairing is off. Machines cannot send connection requests.")
        return
    click.echo(f"Pairing is on for {settings['server_name']} (port {settings['port']}).")
    if settings["advertising"]:
        click.echo(f"Advertised on this network at: {', '.join(settings['addresses'])}")
    else:
        click.echo(
            "Not advertised: the server listens on loopback only, so other "
            "computers cannot reach it. Start it with --host 0.0.0.0 to pair "
            "machines on this network."
        )


@click.group(name="pairing")
def pairing_group() -> None:
    """Approve machines that ask to connect over the LAN."""


@pairing_group.command(name="list")
@_api_options
def list_requests(server: str, api_key: str) -> None:
    """Show waiting requests and their confirmation codes."""
    with _Api(server, api_key) as api:
        pending = api.call("GET", "/pending") or []
    if not pending:
        click.echo("No machines are waiting.")
        return
    header = f"{'CODE':<9}{'NAME':<20}{'HOST':<20}{'ADDRESS':<17}{'MACHINE':<11}{'ADMIN':<10}EXPIRES"
    click.echo(header)
    for p in pending:
        click.echo(
            f"{_code(p['code']):<9}{p['name'][:19]:<20}{(p['hostname'] or '-')[:19]:<20}"
            f"{p['client_ip'][:16]:<17}"
            f"{'confirmed' if p['machine_confirmed'] else 'waiting':<11}"
            f"{'approved' if p['approved'] else '-':<10}{p['expires_in'] // 60}m{p['expires_in'] % 60:02d}s"
        )
    click.echo("\nApprove with: anygarden pairing approve <CODE>")


@pairing_group.command(name="approve")
@click.argument("target")
@click.option("--yes", is_flag=True, help="Do not ask before approving")
@_api_options
def approve(target: str, yes: bool, server: str, api_key: str) -> None:
    """Approve a request by the code the machine shows, or by its ID."""
    with _Api(server, api_key) as api:
        item = _resolve(api, target)
        if not yes and not click.confirm(f"Approve {_describe(item)}?", default=False):
            raise click.ClickException("Not approved.")
        approved = api.call("POST", f"/pending/{item['id']}/approve")
    click.echo(f"Approved {approved['name']}.")
    if not approved["machine_confirmed"]:
        click.echo("The machine connects once its user confirms the code on that machine.")


@pairing_group.command(name="reject")
@click.argument("target")
@_api_options
def reject(target: str, server: str, api_key: str) -> None:
    """Reject a request by its code or ID."""
    with _Api(server, api_key) as api:
        item = _resolve(api, target)
        api.call("POST", f"/pending/{item['id']}/reject")
    click.echo(f"Rejected {item['name']}.")


@pairing_group.command(name="status")
@_api_options
def status(server: str, api_key: str) -> None:
    """Show whether pairing is on and where the server is advertised."""
    with _Api(server, api_key) as api:
        _print_settings(api.call("GET", "/settings"))


@pairing_group.command(name="enable")
@_api_options
def enable(server: str, api_key: str) -> None:
    """Accept pairing requests and advertise this server on the network."""
    with _Api(server, api_key) as api:
        _print_settings(api.call("PUT", "/settings", json={"enabled": True}))


@pairing_group.command(name="disable")
@_api_options
def disable(server: str, api_key: str) -> None:
    """Stop accepting requests, drop waiting ones and stop advertising."""
    with _Api(server, api_key) as api:
        _print_settings(api.call("PUT", "/settings", json={"enabled": False}))
