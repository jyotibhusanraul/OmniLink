"""
Persistent ViGEmBus Xbox 360 + DualShock 4 virtual controller worker.
Reads newline-delimited JSON gamepad state packets from stdin with minimal latency.
"""
import sys
import json

try:
    import vgamepad as vg
except Exception as exc:
    sys.stdout.write(json.dumps({"status": "error", "error": f"vgamepad import failed: {exc}"}) + "\n")
    sys.stdout.flush()
    sys.exit(1)

x360 = None
ds4 = None
active_type = "x360"

try:
    x360 = vg.VX360Gamepad()
    sys.stdout.write(json.dumps({"status": "ready"}) + "\n")
    sys.stdout.flush()
except Exception as exc:
    sys.stdout.write(json.dumps({"status": "error", "error": f"ViGEmBus init failed: {exc}"}) + "\n")
    sys.stdout.flush()
    sys.exit(2)

X360_BUTTON_MAP = {
    "A": vg.XUSB_BUTTON.XUSB_GAMEPAD_A,
    "B": vg.XUSB_BUTTON.XUSB_GAMEPAD_B,
    "X": vg.XUSB_BUTTON.XUSB_GAMEPAD_X,
    "Y": vg.XUSB_BUTTON.XUSB_GAMEPAD_Y,
    "CROSS": vg.XUSB_BUTTON.XUSB_GAMEPAD_A,
    "CIRCLE": vg.XUSB_BUTTON.XUSB_GAMEPAD_B,
    "SQUARE": vg.XUSB_BUTTON.XUSB_GAMEPAD_X,
    "TRIANGLE": vg.XUSB_BUTTON.XUSB_GAMEPAD_Y,
    "LB": vg.XUSB_BUTTON.XUSB_GAMEPAD_LEFT_SHOULDER,
    "RB": vg.XUSB_BUTTON.XUSB_GAMEPAD_RIGHT_SHOULDER,
    "L": vg.XUSB_BUTTON.XUSB_GAMEPAD_LEFT_SHOULDER,
    "R": vg.XUSB_BUTTON.XUSB_GAMEPAD_RIGHT_SHOULDER,
    "START": vg.XUSB_BUTTON.XUSB_GAMEPAD_START,
    "SELECT": vg.XUSB_BUTTON.XUSB_GAMEPAD_BACK,
    "BACK": vg.XUSB_BUTTON.XUSB_GAMEPAD_BACK,
    "GUIDE": vg.XUSB_BUTTON.XUSB_GAMEPAD_GUIDE,
    "HOME": vg.XUSB_BUTTON.XUSB_GAMEPAD_GUIDE,
    "L3": vg.XUSB_BUTTON.XUSB_GAMEPAD_LEFT_THUMB,
    "R3": vg.XUSB_BUTTON.XUSB_GAMEPAD_RIGHT_THUMB,
    "DPAD_UP": vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_UP,
    "DPAD_DOWN": vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_DOWN,
    "DPAD_LEFT": vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_LEFT,
    "DPAD_RIGHT": vg.XUSB_BUTTON.XUSB_GAMEPAD_DPAD_RIGHT,
}

DS4_BUTTON_MAP = {
    "A": vg.DS4_BUTTONS.DS4_BUTTON_CROSS,
    "B": vg.DS4_BUTTONS.DS4_BUTTON_CIRCLE,
    "X": vg.DS4_BUTTONS.DS4_BUTTON_SQUARE,
    "Y": vg.DS4_BUTTONS.DS4_BUTTON_TRIANGLE,
    "CROSS": vg.DS4_BUTTONS.DS4_BUTTON_CROSS,
    "CIRCLE": vg.DS4_BUTTONS.DS4_BUTTON_CIRCLE,
    "SQUARE": vg.DS4_BUTTONS.DS4_BUTTON_SQUARE,
    "TRIANGLE": vg.DS4_BUTTONS.DS4_BUTTON_TRIANGLE,
    "LB": vg.DS4_BUTTONS.DS4_BUTTON_SHOULDER_LEFT,
    "RB": vg.DS4_BUTTONS.DS4_BUTTON_SHOULDER_RIGHT,
    "L": vg.DS4_BUTTONS.DS4_BUTTON_SHOULDER_LEFT,
    "R": vg.DS4_BUTTONS.DS4_BUTTON_SHOULDER_RIGHT,
    "START": vg.DS4_BUTTONS.DS4_BUTTON_OPTIONS,
    "SELECT": vg.DS4_BUTTONS.DS4_BUTTON_SHARE,
    "BACK": vg.DS4_BUTTONS.DS4_BUTTON_SHARE,
    "L3": vg.DS4_BUTTONS.DS4_BUTTON_THUMB_LEFT,
    "R3": vg.DS4_BUTTONS.DS4_BUTTON_THUMB_RIGHT,
}


def clamp(v, lo, hi):
    return max(lo, min(hi, float(v)))


def ensure_type(ctype):
    global x360, ds4, active_type
    if ctype == active_type:
        return
    if ctype == "ds4":
        if x360 is not None:
            x360.reset()
            x360.update()
        if ds4 is None:
            ds4 = vg.VDS4Gamepad()
        active_type = "ds4"
    else:
        if ds4 is not None:
            ds4.reset()
            ds4.update()
        if x360 is None:
            x360 = vg.VX360Gamepad()
        active_type = "x360"


def apply_ds4_dpad(buttons):
    up = bool(buttons.get("DPAD_UP"))
    down = bool(buttons.get("DPAD_DOWN"))
    left = bool(buttons.get("DPAD_LEFT"))
    right = bool(buttons.get("DPAD_RIGHT"))
    d = vg.DS4_DPAD_DIRECTIONS.DS4_BUTTON_DPAD_NONE
    if up and right:
        d = vg.DS4_DPAD_DIRECTIONS.DS4_BUTTON_DPAD_NORTHEAST
    elif up and left:
        d = vg.DS4_DPAD_DIRECTIONS.DS4_BUTTON_DPAD_NORTHWEST
    elif down and right:
        d = vg.DS4_DPAD_DIRECTIONS.DS4_BUTTON_DPAD_SOUTHEAST
    elif down and left:
        d = vg.DS4_DPAD_DIRECTIONS.DS4_BUTTON_DPAD_SOUTHWEST
    elif up:
        d = vg.DS4_DPAD_DIRECTIONS.DS4_BUTTON_DPAD_NORTH
    elif down:
        d = vg.DS4_DPAD_DIRECTIONS.DS4_BUTTON_DPAD_SOUTH
    elif left:
        d = vg.DS4_DPAD_DIRECTIONS.DS4_BUTTON_DPAD_WEST
    elif right:
        d = vg.DS4_DPAD_DIRECTIONS.DS4_BUTTON_DPAD_EAST
    ds4.directional_pad(direction=d)


for raw_line in sys.stdin:
    line = raw_line.strip()
    if not line:
        continue
    try:
        pkt = json.loads(line)
        if pkt.get("cmd") == "reset":
            if x360 is not None:
                x360.reset()
                x360.update()
            if ds4 is not None:
                ds4.reset()
                ds4.update()
            continue

        ctype = pkt.get("controllerType", active_type)
        ensure_type(ctype)

        buttons = pkt.get("buttons", {})
        lx = clamp(pkt.get("lx", 0.0), -1.0, 1.0)
        ly = clamp(pkt.get("ly", 0.0), -1.0, 1.0)
        rx = clamp(pkt.get("rx", 0.0), -1.0, 1.0)
        ry = clamp(pkt.get("ry", 0.0), -1.0, 1.0)
        lt = clamp(pkt.get("lt", 0.0), 0.0, 1.0)
        rt = clamp(pkt.get("rt", 0.0), 0.0, 1.0)

        if active_type == "ds4" and ds4 is not None:
            for name, ds4_btn in DS4_BUTTON_MAP.items():
                if name in buttons:
                    if buttons[name]:
                        ds4.press_button(button=ds4_btn)
                    else:
                        ds4.release_button(button=ds4_btn)
            apply_ds4_dpad(buttons)
            ds4.left_joystick_float(x_value_float=lx, y_value_float=-ly)
            ds4.right_joystick_float(x_value_float=rx, y_value_float=-ry)
            ds4.left_trigger_float(value_float=lt)
            ds4.right_trigger_float(value_float=rt)
            ds4.update()
        elif x360 is not None:
            for name, xusb_btn in X360_BUTTON_MAP.items():
                if name in buttons:
                    if buttons[name]:
                        x360.press_button(button=xusb_btn)
                    else:
                        x360.release_button(button=xusb_btn)
            x360.left_joystick_float(x_value_float=lx, y_value_float=-ly)
            x360.right_joystick_float(x_value_float=rx, y_value_float=-ry)
            x360.left_trigger_float(value_float=lt)
            x360.right_trigger_float(value_float=rt)
            x360.update()
    except Exception:
        pass
