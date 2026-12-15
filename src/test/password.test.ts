import { describe, expect, it } from "vitest";
import { passwordProblem } from "@/lib/suite/password";

describe("password rule", () => {
  it("rejects passwords shorter than 8 characters", () => {
    expect(passwordProblem("abc1")).not.toBeNull();
    expect(passwordProblem("abcde12")).not.toBeNull();
  });
  it("requires letters and numbers", () => {
    expect(passwordProblem("abcdefghij")).not.toBeNull();
    expect(passwordProblem("1234567890")).not.toBeNull();
  });
  it("accepts 8+ characters with letters and numbers", () => {
    expect(passwordProblem("hotel2027")).toBeNull();
    expect(passwordProblem("contraseña9")).toBeNull();
  });
  it("rejects passwords longer than 72 characters", () => {
    expect(passwordProblem("a1".repeat(40))).not.toBeNull();
  });
});
