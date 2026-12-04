using BorisType.CliTransport;
using Xunit;

namespace BorisType.FileSystem.Tests;

public class CatalogSelectTests
{
    [Theory]
    [InlineData("sql:select id,name from collaborators where id = 123 order by name",
        """
        sql:SELECT "id", "name" FROM "collaborators" WHERE "id" = 123 ORDER BY "name"
        """)]
    [InlineData("SQL: select a.id employee, b.name as team from collaborators a left outer join groups as b on a.group_id = b.id where b.code = 'Тест-2' and a.id = 123 order by team desc, a.id asc",
        """sql:SELECT "a"."id" AS "employee", "b"."name" AS "team" FROM "collaborators" AS "a" LEFT JOIN "groups" AS "b" ON "a"."group_id" = "b"."id" WHERE "b"."code" = 'Тест-2' AND "a"."id" = 123 ORDER BY "team" DESC, "a"."id" ASC""")]
    [InlineData("sql:select a.id from server_agents a inner join server_agents b on b.id = a.id",
        """
        sql:SELECT "a"."id" FROM "server_agents" AS "a" JOIN "server_agents" AS "b" ON "b"."id" = "a"."id"
        """)]
    [InlineData("sql:SELECT a.id FROM dbo.server_agents a JOIN public.groups g ON a.id = g.id",
        """
        sql:SELECT "a"."id" FROM "dbo"."server_agents" AS "a" JOIN "public"."groups" AS "g" ON "a"."id" = "g"."id"
        """)]
    [InlineData("sql:SELECT collaborators.id FROM dbo.collaborators",
        """
        sql:SELECT "collaborators"."id" FROM "dbo"."collaborators"
        """)]
    public void RendersSingleProjectionFromParsedParts(string query, string expected) =>
        Assert.Equal(expected, CatalogSelect.Render(query));

    [Theory]
    [InlineData("sql:SELECT name() FROM collaborators")]
    [InlineData("sql:SELECT * FROM collaborators")]
    [InlineData("sql:SELECT c.id FROM (SELECT id FROM collaborators) AS c")]
    [InlineData("sql:SELECT id FROM collaborators; SELECT id FROM groups")]
    [InlineData("sql:SELECT id FROM collaborators -- note")]
    [InlineData("sql:SELECT id FROM collaborators WHERE code = 'abc' OR code = 'xyz'")]
    [InlineData("sql:SELECT id FROM collaborators ORDER BY 1")]
    [InlineData("sql:SELECT id INTO report FROM collaborators")]
    [InlineData("sql:SELECT id FROM other.collaborators")]
    [InlineData("sql:SELECT id FROM dbo.other.collaborators")]
    [InlineData("sql:SELECT id FROM public..collaborators")]
    [InlineData("sql:SELECT dbo.id FROM dbo.collaborators")]
    [InlineData("sql:SELECT unknown.id FROM collaborators known")]
    [InlineData("sql:SELECT a.id FROM collaborators a JOIN groups b ON a.id = a.id")]
    [InlineData("sql:SELECT a.id FROM collaborators a JOIN groups b ON b.id = c.id")]
    [InlineData("sql:SELECT a.id FROM collaborators a JOIN groups a ON a.id = a.id")]
    [InlineData("sql:SELECT id FROM collaborators WHERE id = 123 + 1")]
    public void OtherStatementsRequireAnInstalledQuery(string query) => Assert.Null(CatalogSelect.Render(query));

    [Fact]
    public void BoundsProjectionAndJoinCount()
    {
        Assert.Null(CatalogSelect.Render("sql:select " + string.Join(',', Enumerable.Repeat("name", 129)) + " from groups"));
        var joins = Enumerable.Range(1, 9).Select(i => $" join groups b{i} on a.id = b{i}.id");
        Assert.Null(CatalogSelect.Render("sql:select a.id from groups a" + string.Concat(joins)));
    }
}
