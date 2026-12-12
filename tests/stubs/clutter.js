/* The Clutter constants the extension uses. */
const EventType = {
    KEY_PRESS: 0,
    KEY_RELEASE: 1,
    BUTTON_PRESS: 2,
    BUTTON_RELEASE: 3,
    MOTION: 4,
    TOUCH_BEGIN: 5,
    TOUCH_END: 6,
    SCROLL: 7,
};

const Orientation = {
    HORIZONTAL: 0,
    VERTICAL: 1,
};

const Clutter = {
    // GNOME 50 exposes these as booleans, not enum numbers.
    EVENT_PROPAGATE: false,
    EVENT_STOP: true,
    BUTTON_PRIMARY: 1,
    BUTTON_MIDDLE: 2,
    BUTTON_SECONDARY: 3,
    KEY_Escape: 65307,
    EventType,
    Orientation,
};

export {EventType, Orientation};
export default Clutter;
