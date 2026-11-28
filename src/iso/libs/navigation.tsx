import { useNavigate } from "react-router-dom";
import { navigateTo } from "./apps.js";

/**
 * Returns a navigate function that automatically does a full document request
 * when the target path belongs to another SPA.
 */
export function useAppNavigate() {
    const navigate = useNavigate();
    return (to: string) => navigateTo(to, navigate);
}
