# Configuration for the documentation site (#198), built with Sphinx from these Markdown files
# (MyST). Build: pip install -r docs/requirements.txt && make -C docs html
project = "OpenRituals"
copyright = "2026, OpenRituals contributors"
author = "OpenRituals contributors"

extensions = ["myst_parser", "sphinx_rtd_theme", "sphinx_sitemap", "sphinxext.opengraph"]
source_suffix = {".md": "markdown"}
root_doc = "index"

# Not pages: images and data the pages use, and folders kept for the repository.
# README.md is the contents for browsing docs/ on GitHub; the site's own is index.md.
exclude_patterns = ["_build", "README.md", "readme", "screenshots", "Thumbs.db", ".DS_Store"]

myst_enable_extensions = ["colon_fence", "deflist"]
# Headings get anchors, so links like operations.md#upgrades work as on GitHub.
myst_heading_anchors = 4

html_baseurl = "https://notyusheng.github.io/openrituals/"
sitemap_url_scheme = "{link}"
ogp_site_url = html_baseurl
ogp_site_name = "OpenRituals"
ogp_type = "website"

html_theme = "sphinx_rtd_theme"
html_title = "OpenRituals"
html_static_path = ["_static"]
html_extra_path = ["openapi.json"]
html_theme_options = {"navigation_depth": 3, "titles_only": False}
html_context = {
    "display_github": True,
    "github_user": "NotYuSheng",
    "github_repo": "openrituals",
    "github_version": "main",
    "conf_py_path": "/docs/",
}
