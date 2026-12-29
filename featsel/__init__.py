"""Feature selection for estimating the orientation of a cylindrical can.

The operator drags one box per feature on the flattened label. The tool exports
the label image plus the boxes, which are the SAM box prompts for segmentation.

Each role has a fixed mask colour, one per image channel (B = barcode, G = logo,
R = target_center). Later steps find a feature by its channel, so the colour is
never chosen by the operator.
"""

ROLES = ("target_center", "logo", "barcode")  # order the operator fills them in

ROLE_COLOR = {
    "target_center": {"color": "red", "bgr": (0, 0, 255), "mask_channel_bgr": 2},
    "logo": {"color": "green", "bgr": (0, 255, 0), "mask_channel_bgr": 1},
    "barcode": {"color": "blue", "bgr": (255, 0, 0), "mask_channel_bgr": 0},
}

# Colours for people (page and preview images) only. Barcode and can are both blue in their masks,
# so barcode is drawn purple on screen; the saved colours above never change.
DISPLAY_BGR = {"target_center": (0, 0, 255), "logo": (0, 255, 0), "barcode": (255, 60, 170), "can": (255, 0, 0)}

COLOR_SOURCE = "featsel/__init__.py (one mask channel per feature)"
