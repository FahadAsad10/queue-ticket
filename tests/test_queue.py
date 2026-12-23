from queue_ticket import queue


def test_average_starts_with_first_value_and_moves_slowly():
    avg = queue.update_average(None, 300)
    assert avg == 300
    avg = queue.update_average(avg, 600)
    assert 300 < avg < 600


def test_average_ignores_extremes():
    assert queue.update_average(None, 2) == queue.MIN_SECONDS
    assert queue.update_average(None, 10 * 3600) == queue.MAX_SECONDS


def test_estimate_uses_default_until_there_is_data():
    assert queue.estimate_minutes(3, None) == round(3 * queue.DEFAULT_MINUTES)
    assert queue.estimate_minutes(4, 120) == 8
    assert queue.estimate_minutes(0, 120) == 0


def test_names():
    assert queue.clean_name("  Barber   Gino ", required=True) == "Barber Gino"
    assert queue.clean_name(None, required=False) == ""
    assert queue.ticket_label(7) == "007"
