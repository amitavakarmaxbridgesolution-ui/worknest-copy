import React from "react";
import { Navigate, useLocation } from "react-router-dom";

/** Sends a signed-out visitor to login, and back to the page they opened. */
export default function LoginRedirect() {
  const { pathname, search } = useLocation();
  const target = pathname + search;
  return <Navigate to={target === "/" ? "/login" : `/login?returnTo=${encodeURIComponent(target)}`} replace />;
}
