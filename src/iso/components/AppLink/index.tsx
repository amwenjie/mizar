import React from "react";
import { useAppNavigate } from "../../libs/navigation.js";

export interface IAppLinkProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
    to: string;
    children?: React.ReactNode;
}

/**
 * Link that stays client-side inside the current SPA and falls back to a full
 * document request when the target belongs to another SPA.
 */
export function AppLink({ to, children, onClick, ...rest }: IAppLinkProps) {
    const navigate = useAppNavigate();
    return (
        <a
            {...rest}
            href={to}
            onClick={(event) => {
                onClick?.(event);
                if (event.defaultPrevented) {
                    return;
                }
                event.preventDefault();
                navigate(to);
            }}
        >
            {children}
        </a>
    );
}

export default AppLink;
