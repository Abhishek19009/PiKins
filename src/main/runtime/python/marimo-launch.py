"""PiKins adapter for the pinned marimo 0.25.1 runtime (not a sandbox).

Run the normal editor CLI, with app-owned configuration, the shared interpreter,
manual first run, and pip. No terminal Marimo/agent config is read or changed.
Private config integration is intentionally version-pinned and regression-tested.
"""
import ast
import os
import sys
from pathlib import Path

def main():
    import marimo
    if marimo.__version__ != "0.25.1":
        raise RuntimeError("PiKins requires marimo 0.25.1; use Repair in Plugins.")
    mode = sys.argv[1]
    if mode == "validate":
        source = Path(sys.argv[2]).read_text(encoding="utf-8-sig")
        tree = ast.parse(source)
        imported = any(isinstance(node, ast.Import) and any(alias.name == "marimo" for alias in node.names) or isinstance(node, ast.ImportFrom) and node.module == "marimo" for node in tree.body)
        modules = {alias.asname or alias.name for node in tree.body if isinstance(node, ast.Import) for alias in node.names if alias.name == "marimo"}
        constructors = {alias.asname or alias.name for node in tree.body if isinstance(node, ast.ImportFrom) and node.module == "marimo" for alias in node.names if alias.name == "App"}
        app = any(isinstance(node, (ast.Assign, ast.AnnAssign)) and isinstance(node.value, ast.Call) and (isinstance(node.value.func, ast.Attribute) and isinstance(node.value.func.value, ast.Name) and node.value.func.value.id in modules and node.value.func.attr == "App" or isinstance(node.value.func, ast.Name) and node.value.func.id in constructors) for node in tree.body)
        if not imported or not app:
            raise ValueError("This .py file is not a Marimo notebook (a Marimo App declaration is required).")
        import re
        import tomlkit
        from packaging.specifiers import SpecifierSet
        match = re.search(r"(?m)^# /// script\r?\n(.*?)^# ///\s*$", source, re.S | re.M)
        if match:
            metadata = tomlkit.parse("\n".join(line[2:] if line.startswith("# ") else line[1:] for line in match.group(1).splitlines()))
            requires = metadata.get("requires-python")
            if requires and not SpecifierSet(str(requires)).contains(".".join(map(str, sys.version_info[:3]))):
                raise ValueError(f"Notebook requires Python {requires}; shared environment is {sys.version.split()[0]}.")
        print("Valid Marimo notebook")
        return
    if mode not in ("edit", "check"):
        raise ValueError("Unknown PiKins Marimo operation")
    config_path = Path(sys.argv[2]) / ".marimo.toml"
    config_path.parent.mkdir(parents=True, exist_ok=True)
    if not config_path.exists():
        config_path.write_text("[package_management]\nmanager = 'pip'\n[runtime]\nauto_instantiate = false\n", encoding="utf-8")
    import marimo._config.manager as manager
    manager.UserConfigManager.get_config_path = lambda self: str(config_path)
    manager.is_trusted_user_config_path = lambda value: Path(value).resolve() == config_path.resolve()
    original = manager.MarimoConfigManager.get_config

    def app_config(self, *, hide_secrets=True):
        value = original(self, hide_secrets=hide_secrets)
        value["package_management"]["manager"] = "pip"
        value["runtime"]["auto_instantiate"] = False
        value["runtime"]["dotenv"] = []
        return value

    manager.MarimoConfigManager.get_config = app_config
    os.environ["PIP_REQUIRE_VIRTUALENV"] = "true"
    from marimo._cli.cli import main as cli
    cli(args=[mode, *sys.argv[3:]], prog_name="marimo")

if __name__ == "__main__":
    main()
