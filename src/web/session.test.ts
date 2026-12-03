import assert from "node:assert/strict"
import { test } from "node:test"
import {
  appAccess,
  hasSession,
  readCookie,
  safeNext,
  sessionValue,
  SESSION_COOKIE,
} from "./session"

const base = {
  pathname: "/",
  method: "GET",
  accept: "text/html",
  rsc: null,
  authorized: false,
  passwordSet: true,
  production: true,
}

test("a page without a session goes to the password form", () => {
  assert.equal(appAccess(base), "login")
  assert.equal(
    appAccess({ ...base, accept: "*/*", pathname: "/api/clients" }),
    "unauthorized"
  )
  assert.equal(appAccess({ ...base, pathname: "/login" }), "allow")
  assert.equal(
    appAccess({
      ...base,
      pathname: "/api/login",
      method: "POST",
      accept: "*/*",
    }),
    "allow"
  )
})

test("a valid session opens the app and skips the form", () => {
  assert.equal(appAccess({ ...base, authorized: true }), "allow")
  assert.equal(
    appAccess({ ...base, authorized: true, pathname: "/login" }),
    "home"
  )
})

test("development without a password stays open", () => {
  assert.equal(
    appAccess({ ...base, passwordSet: false, production: false }),
    "allow"
  )
  assert.equal(
    appAccess({ ...base, passwordSet: false, production: true }),
    "unavailable"
  )
})

test("the session cookie matches only the value derived from the password", () => {
  const value = sessionValue("secret")
  const header = `other=1; ${SESSION_COOKIE}=${value}`
  assert.equal(readCookie(header, SESSION_COOKIE), value)
  assert.equal(hasSession(header, "secret"), true)
  assert.equal(hasSession(header, "other"), false)
  assert.equal(hasSession(null, "secret"), false)
})

test("the return path stays on this site", () => {
  assert.equal(safeNext("/clients/abc"), "/clients/abc")
  assert.equal(safeNext("https://evil.example"), "/")
  assert.equal(safeNext("//evil.example"), "/")
  assert.equal(safeNext("/login"), "/")
  assert.equal(safeNext(undefined), "/")
})
