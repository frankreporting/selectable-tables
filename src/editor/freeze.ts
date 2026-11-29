/**
 * On a table's box when its theme collapses the table's borders: styles.css has the cells draw their own then. With
 * collapsed borders, every row the table adds repaints the whole table on screen, and collapsed borders belong to the
 * table, so they'd stay behind when pinned cells move. A theme with separate borders already has its cells draw them,
 * so they're left as they are.
 */
export const OWN_BORDERS_CLASS = 'selectable-tables-own-borders';

/**
 * Whether this device can pin a table's rows: that takes scroll-driven animations, which an iPhone or iPad
 * has only from iOS 26. Without them every table reads as freezing nothing, and scrolls as usual rather than
 * pinning its columns and not its rows.
 */
export const canFreeze = () => CSS.supports('animation-timeline', 'view()');
