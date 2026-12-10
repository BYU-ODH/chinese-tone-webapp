from django.contrib.auth.models import User
from django.test import TestCase
from django.urls import reverse


class LogoutTests(TestCase):
    def setUp(self):
        User.objects.create_user("student", password="pw")
        self.client.login(username="student", password="pw")

    def test_account_menu_offers_logout(self):
        response = self.client.get(reverse("shop"))
        self.assertContains(response, f'action="{reverse("logout")}"')
        self.assertContains(response, "Signed in as student")

    def test_logout_ends_session_and_returns_to_landing(self):
        response = self.client.post(reverse("logout"))
        self.assertRedirects(response, reverse("landing"))
        self.assertNotIn("_auth_user_id", self.client.session)
