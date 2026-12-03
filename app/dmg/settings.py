# dmgbuild settings for the Marlin installer window. Sizes and positions are in points.
# dmgbuild writes the Finder layout itself, so no Finder window opens during a build.
import os

app = defines["app"]                # path to the signed Marlin.app
background = defines["background"]  # background.png, with background@2x.png beside it

format = "UDZO"
files = [app]
symlinks = {"Applications": "/Applications"}
hide_extension = ["Marlin.app"]
icon = os.path.join(app, "Contents", "Resources", "app.icns")  # volume icon

# The artwork in background.svg is 660 x 400 and the icon centres match it.
# The window height includes the 32 pt title bar.
window_rect = ((240, 180), (660, 432))
icon_size = 120
text_size = 13
label_pos = "bottom"
icon_locations = {"Marlin.app": (180, 196), "Applications": (480, 196)}

default_view = "icon-view"
show_icon_preview = False
include_icon_view_settings = True
include_list_view_settings = False
arrange_by = None
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
