import { NextResponse } from "next/server";

export async function POST() {
  return NextResponse.json({ error: "Mock top-ups are disabled. Use the verified payment checkout." }, { status: 410 });
}
