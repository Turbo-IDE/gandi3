/**
 * 「显示 / 隐藏」那只眼睛，内联版。
 *
 * 和 `ui/icons/show.svg`、`hide.svg` 是同一笔画，区别只在颜色走 `currentColor`
 * 而不是写死的灰。`<img src>` 里的 SVG 继承不到外面的文字色，于是选中那一行是蓝底
 * 白字、眼睛还是那个灰，几乎看不见。改成内联之后，它跟着 `.sx-action` 的 color
 * 走：平时是 `--g-text-dim`，选中行上是 `--g-on-accent`。
 */

export const eyeShow = (
    <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
            d="M17.7857 9.1625C17.993 9.39219 18.1078 9.6906 18.1078 10C18.1078 10.3094 17.993 10.6078 17.7857 10.8375C16.4732 12.25 13.4857 15 9.99822 15C6.51072 15 3.52322 12.25 2.21072 10.8375C2.00342 10.6078 1.88867 10.3094 1.88867 10C1.88867 9.6906 2.00342 9.39219 2.21072 9.1625C3.52322 7.75 6.51072 5 9.99822 5C13.4857 5 16.4732 7.75 17.7857 9.1625Z"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
        />
        <path
            d="M10 12.5C11.3807 12.5 12.5 11.3807 12.5 10C12.5 8.61929 11.3807 7.5 10 7.5C8.61929 7.5 7.5 8.61929 7.5 10C7.5 11.3807 8.61929 12.5 10 12.5Z"
            fill="currentColor"
        />
    </svg>
);

export const eyeHide = (
    <svg width="15" height="15" viewBox="0 0 20 8" fill="none" aria-hidden="true">
        <path
            d="M1 1C1 1 4.15 4.6 10 4.6C15.85 4.6 19 1 19 1"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        />
        <path
            d="M2.8 2.4805L1 4.6"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        />
        <path
            d="M19 4.6L17.2036 2.4832"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        />
        <path
            d="M7.2225 4.312L6.3999 6.85"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        />
        <path
            d="M12.7566 4.3192L13.5999 6.85"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        />
    </svg>
);
