"""A real Gemini-powered agent with tool calls, traced by Inspectra.

Gemini calls are traced automatically (OpenInference); our own functions use @observe.
Some questions are deliberately hard (unknown items, missing data) so judges find failures.

    pip install -e "sdks/python[google-genai]" google-genai
    export INSPECTRA_API_KEY=insp_...   GEMINI_API_KEY=...
    python examples/gemini_agent.py
"""

import json
import os

import inspectra

inspectra.init(service_name="gemini-travel-agent", environment="dev")  # auto-traces google-genai

from google import genai  # noqa: E402  (import after init so it is instrumented)

MODEL = os.environ.get("AGENT_MODEL", "gemini-3.5-flash")
client = genai.Client(api_key=os.environ["GEMINI_API_KEY"])

FLIGHTS = {
    ("DEL", "BOM"): [{"flight": "AI 805", "price_inr": 5400}, {"flight": "6E 2134", "price_inr": 4200}],
    ("BLR", "GOI"): [{"flight": "6E 717", "price_inr": 3900}],
}
WEATHER = {"BOM": "32°C, humid", "GOI": "30°C, light rain", "DEL": "18°C, smog"}


@inspectra.observe(kind="tool")
def search_flights(origin: str, destination: str) -> list:
    return FLIGHTS.get((origin.upper(), destination.upper()), [])


@inspectra.observe(kind="tool")
def get_weather(city_code: str) -> str:
    if city_code.upper() not in WEATHER:
        raise LookupError(f"No weather data for {city_code}")
    return WEATHER[city_code.upper()]


def plan(question: str) -> dict:
    response = client.models.generate_content(
        model=MODEL,
        contents=(
            "Extract the trip from this request as JSON with keys origin, destination "
            "(3-letter IATA codes) and needs_weather (bool). Request: " + question
        ),
        config={"response_mime_type": "application/json"},
    )
    return json.loads(response.text)


@inspectra.observe(kind="agent", name="travel_agent")
def travel_agent(question: str) -> str:
    trip = plan(question)
    flights = search_flights(trip["origin"], trip["destination"])
    weather = None
    if trip.get("needs_weather"):
        try:
            weather = get_weather(trip["destination"])
        except LookupError as err:
            weather = f"unavailable ({err})"
    response = client.models.generate_content(
        model=MODEL,
        contents=(
            f"User asked: {question}\nFlights found: {flights}\nWeather: {weather}\n"
            "Answer briefly using ONLY this data. If no flights were found, say so."
        ),
    )
    return response.text


QUESTIONS = [
    "Cheapest flight from Delhi to Mumbai? Also, how's the weather there?",
    "I want to fly Bangalore to Goa, what are my options?",
    "Find me a flight from Chennai to Kolkata",  # no data: the agent must not invent flights
    "Flights from Delhi to Jaipur and the weather in Jaipur?",  # no flights, no weather
]

if __name__ == "__main__":
    for q in QUESTIONS:
        with inspectra.trace_context(session_id="gemini-demo", user_id="tester"):
            print(f"\nQ: {q}\nA: {travel_agent(q)}")
    inspectra.flush()
