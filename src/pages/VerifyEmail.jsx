import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { confirmVerification, resendVerification } from "../api/auth";

export default function VerifyEmail() {
  const [status, setStatus] = useState("verifying");
  const [message, setMessage] = useState("Verifying your email...");
  const [resendMessage, setResendMessage] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("id");
    const hash = params.get("hash");
    const query = params.toString();

    if (!id || !hash) {
      setStatus("error");
      setMessage("Invalid verification link.");
      return;
    }

    confirmVerification(id, hash, query)
      .then((data) => {
        setStatus("success");
        setMessage(data.message || "Email verified successfully.");
      })
      .catch((err) => {
        setStatus("error");
        setMessage(err.response?.data?.message || "Could not verify your email.");
      });
  }, []);

  async function resend() {
    setResendMessage("");
    try {
      const data = await resendVerification();
      setResendMessage(data.message || "Verification link sent.");
    } catch (err) {
      setResendMessage(err.response?.data?.message || "Could not send verification email. Please sign in first.");
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-semibold text-slate-900 mb-1">Email verification</h1>
        <p className="text-sm text-slate-500 mb-6">Checking your verification link...</p>

        {status === "verifying" && (
          <div className="mb-4 rounded-md bg-slate-100 border border-slate-200 px-3 py-2 text-sm text-slate-700">
            {message}
          </div>
        )}
        {status === "success" && (
          <div className="mb-4 rounded-md bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-700">
            {message}
          </div>
        )}
        {status === "error" && (
          <>
            <div className="mb-4 rounded-md bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
              {message}
            </div>
            <button
              onClick={resend}
              className="w-full rounded-md bg-slate-900 text-white text-sm font-medium py-2 hover:bg-slate-800"
            >
              Resend verification email
            </button>
            {resendMessage && <p className="mt-2 text-sm text-slate-600">{resendMessage}</p>}
          </>
        )}

        <p className="text-sm text-slate-500 mt-4">
          <Link to="/login" className="text-slate-900 font-medium hover:underline">
            Back to sign in
          </Link>
        </p>
      </div>
    </div>
  );
}